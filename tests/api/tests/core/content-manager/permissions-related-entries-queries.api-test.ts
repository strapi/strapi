import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  scaffoldContentType,
  stopAllServers,
  type AdminPermission,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../helpers';
import { asRq, type Rq } from './utils/rq';

type ListBody = {
  results: Array<{ title: string }>;
  pagination: { total: number };
};

const READ = 'plugin::content-manager.explorer.read';

const catUid: UID.ContentType = 'api::query-cat.query-cat';
const articleUid: UID.ContentType = 'api::query-article.query-article';
const ownerUid: UID.ContentType = 'api::query-owner.query-owner';
const tagUid: UID.ContentType = 'api::query-tag.query-tag';
const pageUid: UID.ContentType = 'api::query-page.query-page';
const bookUid: UID.ContentType = 'api::query-book.query-book';
const shelfUid: UID.ContentType = 'api::query-shelf.query-shelf';

const collectionType = (
  name: string,
  attributes: ContentTypeDefinition['attributes'],
  options: Partial<ContentTypeDefinition> = {}
): ContentTypeDefinition => ({
  kind: 'collectionType',
  singularName: `query-${name}`,
  pluralName: `query-${name}s`,
  displayName: `Query ${name}`,
  draftAndPublish: false,
  attributes,
  ...options,
});

const models = [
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
];

// One role and one user for each request the tests make, seeded before the boot
const rolePermissions: Record<string, AdminPermission[]> = {
  'some-locales': [
    { action: READ, subject: articleUid, properties: { fields: ['title', 'cat'] } },
    { action: READ, subject: catUid, properties: { fields: ['name'], locales: ['en'] } },
  ],
  'nested-sort': [
    { action: READ, subject: pageUid, properties: { fields: ['title', 'tag'] } },
    { action: READ, subject: tagUid, properties: { fields: ['name', 'owner'] } },
  ],
  identity: [
    { action: READ, subject: shelfUid, properties: { fields: ['title', 'books', 'mainBook'] } },
  ],
  rules: [
    { action: READ, subject: shelfUid, properties: { fields: ['title', 'books', 'mainBook'] } },
    { action: READ, subject: bookUid, properties: { fields: ['title'] } },
    {
      action: READ,
      subject: bookUid,
      properties: { fields: ['title', 'secret'] },
      conditions: ['admin::is-creator'],
    },
  ],
};

const roleNames = Object.keys(rolePermissions);

const userOf = (name: string) => ({
  firstname: name,
  lastname: 'User',
  email: `query.${name}@strapi.io`,
  password: 'Query123',
  roles: [`query-${name}`],
});

// Articles: T1 -> Charlie, T2 -> Alpha, T3 -> Bravo (fr), T4 without cat
const cats = [
  { ref: 'alpha', name: 'Alpha', locale: 'en' },
  { ref: 'bravo', name: 'Bravo', locale: 'fr' },
  { ref: 'charlie', name: 'Charlie', locale: 'en' },
];
const articles: Array<[string, string | null]> = [
  ['T1', 'charlie'],
  ['T2', 'alpha'],
  ['T3', 'bravo'],
  ['T4', null],
];

/**
 * The relation filters and sorts of the list view keep the results they have without the
 * related type's read rules, wherever those rules reveal nothing: on localized related types,
 * on the identity of the related entries and on the fields the rule without conditions grants.
 */
describe('Admin Permissions - relation filters and sorts', () => {
  let ctx: TestApp;
  let adminRq: Rq;

  const requests: Record<string, Rq> = {};
  const ids: Record<string, Data.ID> = {};
  const documentIds: Record<string, Data.DocumentID> = {};

  const createRequest = (name: string) => ({ rq: requests[name] });

  const list = async (rq: Rq, uid: UID.ContentType, qs: Record<string, unknown>) => {
    const res = await rq({ method: 'GET', url: `/content-manager/collection-types/${uid}`, qs });

    expect(res.statusCode).toBe(200);

    return (res.body as ListBody).results.map((result) => result.title);
  };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-permissions-queries',
      scaffold(app) {
        models.forEach((model) => scaffoldContentType(app, model));
      },
      seed: {
        locales: [{ code: 'fr', name: 'French' }],
        adminRoles: roleNames.map((name) => ({
          name: `query-${name}`,
          code: `query-${name}`,
          description: name,
          permissions: rolePermissions[name],
        })),
        adminUsers: [SUPER_ADMIN, ...roleNames.map(userOf)],
        entries: [
          ...cats.map(({ ref, name, locale }) => ({
            uid: catUid,
            ref,
            locale,
            data: { name },
          })),
          ...articles.map(([title, cat]) => {
            const catEntry = cats.find(({ ref }) => ref === cat);

            return {
              uid: articleUid,
              data: {
                title,
                ...(catEntry
                  ? {
                      cat: {
                        connect: [{ documentId: { $ref: catEntry.ref }, locale: catEntry.locale }],
                      },
                    }
                  : {}),
              },
            };
          }),
          { uid: ownerUid, ref: 'owner', data: { name: 'O', secret: 'S' } },
          { uid: tagUid, ref: 'tag', data: { name: 'Tag', owner: { $ref: 'owner' } } },
          { uid: pageUid, data: { title: 'Page', tag: { $ref: 'tag' } } },
          // Shelf A holds book A, shelf B holds no book
          { uid: bookUid, ref: 'bookA', data: { title: 'Book A', secret: 'a' } },
          {
            uid: shelfUid,
            data: { title: 'Shelf A', books: [{ $ref: 'bookA' }], mainBook: { $ref: 'bookA' } },
          },
          { uid: shelfUid, data: { title: 'Shelf B' } },
        ],
      },
    });

    adminRq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    for (const name of roleNames) {
      requests[name] = asRq(await createAdminClient(ctx.server, userOf(name)));
    }

    const bookA = ctx.seeded.entries.find((entry) => entry.ref === 'bookA')!;
    ids.bookA = bookA.id;
    documentIds.bookA = bookA.documentId;
  });

  afterAll(stopAllServers);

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
      const { rq } = createRequest('some-locales');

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
    const { rq } = createRequest('nested-sort');

    expect(await list(rq, pageUid, { sort: 'tag.owner.name:asc' })).toEqual(['Page']);
    expect(await list(rq, pageUid, { sort: { tag: { owner: { name: 'asc' } } } })).toEqual([
      'Page',
    ]);
  });

  test('the filters on the identity of related entries the role cannot read are kept', async () => {
    const { rq } = createRequest('identity');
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
    let rq: Rq;

    beforeAll(() => {
      ({ rq } = createRequest('rules'));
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
