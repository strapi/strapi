import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  scaffoldComponent,
  scaffoldContentType,
  stopAllServers,
} from '@strapi/tests-shared';

import {
  createAdminClient,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type Method,
  type Response,
  type TestApp,
} from '../../../helpers';

const CATEGORY_UID: UID.ContentType = 'api::category.category';
const TAG_UID: UID.ContentType = 'api::tag.tag';

interface Tag {
  id: Data.ID;
  documentId: Data.DocumentID;
  locale: string;
  name: string;
}

interface Compo {
  id?: Data.ID;
  name?: string;
  tag?: Tag | null;
}

interface Outer {
  name: string;
  mid: { heading: string; inners: Array<{ label: string }> };
}

/** A category row, with what the tests populate. */
interface Category {
  documentId: Data.DocumentID;
  locale: string;
  updatedAt: string;
  publishedAt: string | null;
  nonLocalized: string | null;
  nonLocalizedCompo: Compo;
  nonLocalizedRepeatableCompo: Compo[];
  nestedProfile: Outer;
  nonLocalizedDz: Array<Outer & { __component: string }>;
}

interface CompoInput {
  tag: { connect?: Tag[]; disconnect?: Tag[] };
}

type Rq = (options: {
  url: string;
  method?: Method;
  body?: unknown;
  qs?: Record<string, unknown>;
}) => Promise<{ statusCode: number; body: Response['body'] }>;

let ctx: TestApp;
let rq: Rq;

const localized = { i18n: { localized: true } };
const nonLocalized = { i18n: { localized: false } };

const compo = {
  uid: 'default.compo',
  displayName: 'compo',
  attributes: {
    name: {
      type: 'string',
    },
    tag: {
      type: 'relation',
      relation: 'oneToOne',
      target: TAG_UID,
    },
  },
};

const innerCompo = {
  uid: 'default.inner',
  displayName: 'inner',
  attributes: {
    label: {
      type: 'string',
    },
  },
};

const midCompo = {
  uid: 'default.mid',
  displayName: 'mid',
  attributes: {
    heading: {
      type: 'string',
    },
    inners: {
      type: 'component',
      component: 'default.inner',
      repeatable: true,
    },
  },
};

const outerCompo = {
  uid: 'default.outer',
  displayName: 'outer',
  attributes: {
    name: {
      type: 'string',
    },
    mid: {
      type: 'component',
      component: 'default.mid',
      repeatable: false,
    },
  },
};

const data: { tags: Tag[] } = {
  tags: [],
};

const allLocales = [
  { code: 'ko', name: 'Korean' },
  { code: 'it', name: 'Italian' },
  { code: 'fr', name: 'French' },
  { code: 'es-AR', name: 'Spanish (Argentina)' },
];

const allLocaleCodes = allLocales.map((locale) => locale.code);

// Make the tags available in all locales except one so we can test relation cases
// when the locale relation does not exist
const tagsAvailableIn = allLocaleCodes.slice(1);

const transformConnectToDisconnect = (data: CompoInput | CompoInput[]) => {
  const transformObject = (obj: CompoInput) => {
    if (obj.tag && obj.tag.connect) {
      obj.tag.disconnect = obj.tag.connect;
      delete obj.tag.connect;
    }
  };

  if (Array.isArray(data)) {
    data.forEach((item) => transformObject(item));
  } else if (typeof data === 'object' && data !== null) {
    transformObject(data);
  }

  return data;
};

const findCategory = (params: Record<string, unknown>) =>
  queryDb<Category>(ctx.server, CATEGORY_UID, 'findOne', params);

const create = async (uid: UID.ContentType, payload: Record<string, unknown>) => {
  return rq({
    method: 'POST',
    url: `/content-manager/collection-types/${uid}`,
    body: payload,
  });
};

const update = async (
  uid: UID.ContentType,
  documentId: Data.DocumentID,
  payload: Record<string, unknown>
) => {
  return rq({
    method: 'PUT',
    url: `/content-manager/collection-types/${uid}/${documentId}`,
    body: payload,
  });
};

const publish = async (
  uid: UID.ContentType,
  documentId: Data.DocumentID,
  payload: Record<string, unknown>
) => {
  return rq({
    method: 'POST',
    url: `/content-manager/collection-types/${uid}/${documentId}/actions/publish`,
    body: payload,
  });
};

const unpublish = async (
  uid: UID.ContentType,
  documentId: Data.DocumentID,
  payload: Record<string, unknown>
) => {
  return rq({
    method: 'POST',
    url: `/content-manager/collection-types/${uid}/${documentId}/actions/unpublish`,
    body: payload,
  });
};

describe('i18n', () => {
  // The old suite's request helper: `{ url, method, body, qs }` in, `{ statusCode, body }` out.
  const asRq =
    (client: Client): Rq =>
    async ({ url, method = 'GET', body, qs }) => {
      const res = await client.request(url, { method, body, query: qs });
      return { statusCode: res.status, body: res.body };
    };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'i18n-non-localized-fields',
      scaffold(app) {
        for (const component of [innerCompo, midCompo, outerCompo, compo]) {
          scaffoldComponent(app, component);
        }
        scaffoldContentType(app, {
          singularName: 'tag',
          displayName: 'Tag',
          // Without draft and publish, relations to tags are kept when a category is published
          draftAndPublish: false,
          pluginOptions: localized,
          attributes: {
            name: {
              type: 'string',
              pluginOptions: localized,
            },
            nonLocalized: {
              type: 'string',
              pluginOptions: nonLocalized,
            },
          },
        });
        scaffoldContentType(app, {
          singularName: 'category',
          pluralName: 'categories',
          displayName: 'Category',
          draftAndPublish: true,
          pluginOptions: localized,
          attributes: {
            name: {
              type: 'string',
              unique: true,
              pluginOptions: localized,
            },
            nonLocalized: {
              type: 'string',
              pluginOptions: nonLocalized,
            },
            nonLocalizedCompo: {
              component: 'default.compo',
              type: 'component',
              repeatable: false,
              pluginOptions: nonLocalized,
            },
            nonLocalizedRepeatableCompo: {
              component: 'default.compo',
              type: 'component',
              repeatable: true,
              pluginOptions: nonLocalized,
            },
            nestedProfile: {
              component: 'default.outer',
              type: 'component',
              repeatable: false,
              pluginOptions: nonLocalized,
            },
            nonLocalizedDz: {
              type: 'dynamiczone',
              components: ['default.compo', 'default.outer'],
              pluginOptions: nonLocalized,
            },
          },
        });
      },
      seed: {
        locales: allLocales,
        adminUsers: [SUPER_ADMIN],
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  });

  afterAll(stopAllServers);

  describe('Non localized fields', () => {
    let documentId: Data.DocumentID = '';

    beforeAll(async () => {
      // Create a document with an entry in every locale with the localized
      // field filled in. This field can be different across locales
      const res = await create('api::category.category', { name: `Test` });
      expect(res.statusCode).toBe(201);
      documentId = res.body.data.documentId;

      for (const locale of allLocaleCodes) {
        const localeRes = await update('api::category.category', documentId, {
          locale,
          name: `Test ${locale}`,
        });
        expect(localeRes.statusCode).toBe(200);
      }

      // Create 2 tags in the default locale
      const [tag1, tag2] = await Promise.all([
        create('api::tag.tag', { name: `Test tag` }),
        create('api::tag.tag', { name: `Test tag 2` }),
      ]);
      expect([tag1.statusCode, tag2.statusCode]).toEqual([201, 201]);
      data.tags.push(tag1.body.data);
      data.tags.push(tag2.body.data);

      for (const locale of tagsAvailableIn) {
        // Create 2 tags for every other locale that supports tags
        const [localeTag1, localeTag2] = await Promise.all([
          update('api::tag.tag', tag1.body.data.documentId, {
            locale,
            name: `Test tag ${locale}`,
          }),
          update('api::tag.tag', tag2.body.data.documentId, {
            locale,
            name: `Test tag ${locale} 2`,
          }),
        ]);
        expect([localeTag1.statusCode, localeTag2.statusCode]).toEqual([200, 200]);

        data.tags.push(localeTag1.body.data);
        data.tags.push(localeTag2.body.data);
      }
    });

    // Test non localized behaviour across these actions
    const actionsToTest = [['publish'], ['unpublish + discard'], ['update']];

    describe('Scalar non localized fields', () => {
      const attribute = 'nonLocalized';

      test('Modify a scalar non localized field - Publish', async () => {
        const res = await publish('api::category.category', documentId, { [attribute]: 'publish' });

        expect(res.statusCode).toBe(200);

        // Expect all locales to be updates, both draft and published versions
        for (const locale of allLocaleCodes) {
          const localeRes = await findCategory({
            where: {
              documentId,
              publishedAt: null,
              locale: { $eq: locale },
            },
          });

          // The locale should now have the same value as the default locale.
          expect(localeRes[attribute]).toEqual('publish');
        }
      });

      test('Modify a scalar non localized field - Unpublish + Discard', async () => {
        // Publish the default locale entry
        let res = await publish('api::category.category', documentId, { [attribute]: 'unpublish' });
        expect(res.statusCode).toBe(200);

        // Update the default locale draft entry with random data
        const randomData = 'random';
        res = await update('api::category.category', documentId, { [attribute]: randomData });
        expect(res.statusCode).toBe(200);

        // Unpublish the default locale entry
        res = await unpublish('api::category.category', documentId, { discardDraft: true });

        expect(res.statusCode).toBe(200);

        // Expect all locales to be updates, both draft and published versions
        for (const locale of allLocaleCodes) {
          const localeRes = await findCategory({
            where: {
              documentId,
              publishedAt: null,
              locale: { $eq: locale },
            },
          });

          // The locale should now have the same value as the default locale.
          expect(localeRes[attribute]).toEqual('unpublish');
        }
      });

      test('Modify a scalar non localized field - Update', async () => {
        const updatedValue = 'update';

        const res = await update('api::category.category', documentId, {
          [attribute]: updatedValue,
        });

        expect(res.statusCode).toBe(200);

        // Expect all locales to be updates, both draft and published versions
        for (const locale of allLocaleCodes) {
          const localeRes = await findCategory({
            where: {
              documentId,
              publishedAt: null,
              locale: { $eq: locale },
            },
          });

          // The locale should now have the same value as the default locale.
          expect(localeRes[attribute]).toEqual(updatedValue);
        }
      });
    });

    describe('Scalar field within a non localized component', () => {
      describe.each(actionsToTest)('', (method) => {
        test(`Modify a scalar field within a non localized component - Method ${method}`, async () => {
          const isPublish = method === 'publish';
          const isUnpublish = method.includes('unpublish');

          const key = 'nonLocalizedCompo';
          const updateAt = [{ key: 'name', value: 'Compo Name' }];

          const updatedValue = updateAt.reduce<Record<string, string>>((acc, { key, value }) => {
            return { ...acc, [key]: `${key}::${value}::${method}` };
          }, {});

          if (isPublish) {
            // Publish the default locale entry
            const res = await rq({
              method: 'POST',
              url: `/content-manager/collection-types/api::category.category/${documentId}/actions/publish`,
              body: {
                [key]: updatedValue,
              },
            });
            expect(res.statusCode).toBe(200);
          } else if (isUnpublish) {
            // Publish the default locale entry
            let res = await rq({
              method: 'POST',
              url: `/content-manager/collection-types/api::category.category/${documentId}/actions/publish`,
              body: {
                [key]: updatedValue,
              },
            });
            expect(res.statusCode).toBe(200);

            const randomData: Record<string, string> = {};
            Object.entries(updatedValue).forEach(([key, value]) => {
              if (typeof value === 'string') {
                randomData[key] = 'random';
              } else {
                randomData[key] = value;
              }
            });

            // Update the default locale draft entry with random data
            res = await rq({
              method: 'PUT',
              url: `/content-manager/collection-types/api::category.category/${documentId}`,
              body: {
                [key]: randomData,
              },
            });
            expect(res.statusCode).toBe(200);

            // Unpublish the default locale entry
            res = await rq({
              method: 'POST',
              url: `/content-manager/collection-types/api::category.category/${documentId}/actions/unpublish`,
              body: {
                discardDraft: true,
              },
            });
            expect(res.statusCode).toBe(200);
          } else {
            const res = await rq({
              method: 'PUT',
              url: `/content-manager/collection-types/api::category.category/${documentId}`,
              body: {
                [key]: updatedValue,
              },
            });
            expect(res.statusCode).toBe(200);
          }

          for (const locale of allLocaleCodes) {
            const localeRes = await findCategory({
              where: {
                documentId,
                publishedAt: null,
                locale: { $eq: locale },
              },
              populate: [key],
            });

            // Make sure non localized component fields in other locales have been updated in the same way.
            expect(localeRes[key]).toEqual(expect.objectContaining(updatedValue));
          }
        });
      });
    });

    describe.each([false, true])('', (isRepeatable) => {
      describe('Relation within a non localized component', () => {
        describe.each(actionsToTest)('', (method) => {
          test(`Modify a relation within a non localized component - Method ${method} - Repeatable ${isRepeatable}`, async () => {
            const isPublish = method === 'publish';
            const isUnpublish = method.includes('unpublish');

            const key = isRepeatable ? 'nonLocalizedRepeatableCompo' : 'nonLocalizedCompo';
            const connectRelationAt = 'tag';

            let updatedValue: CompoInput | CompoInput[];
            if (isRepeatable) {
              const localeTags = data.tags.filter((tag) => tag.locale === 'en');

              updatedValue = [
                {
                  [connectRelationAt]: {
                    connect: [localeTags[0]],
                  },
                },
                {
                  [connectRelationAt]: {
                    connect: [localeTags[1]],
                  },
                },
              ];
            } else {
              updatedValue = {
                [connectRelationAt]: {
                  connect: [data.tags.find((tag) => tag.locale === 'en')!],
                },
              };
            }

            let res;
            if (isPublish) {
              // Publish the default locale entry
              res = await rq({
                method: 'POST',
                url: `/content-manager/collection-types/api::category.category/${documentId}/actions/publish`,
                body: {
                  [key]: updatedValue,
                },
              });
            } else if (isUnpublish) {
              // Publish the default locale entry
              const publishRes = await rq({
                method: 'POST',
                url: `/content-manager/collection-types/api::category.category/${documentId}/actions/publish`,
                body: {
                  [key]: updatedValue,
                },
              });
              expect(publishRes.statusCode).toBe(200);

              // Update the default locale draft entry to remove any connected tags
              const updateRes = await rq({
                method: 'PUT',
                url: `/content-manager/collection-types/api::category.category/${documentId}`,
                body: {
                  [key]: transformConnectToDisconnect(structuredClone(updatedValue)),
                },
              });
              expect(updateRes.statusCode).toBe(200);

              // Unpublish the default locale entry
              res = await rq({
                method: 'POST',
                url: `/content-manager/collection-types/api::category.category/${documentId}/actions/unpublish`,
                body: {
                  discardDraft: true,
                },
              });
            } else {
              res = await rq({
                method: 'PUT',
                url: `/content-manager/collection-types/api::category.category/${documentId}`,
                body: {
                  [key]: updatedValue,
                },
              });
            }
            expect(res.statusCode).toBe(200);

            // If we have connected a relation, we should expect the count to
            // equal the number of relations we have connected
            const fieldData = res.body.data[key];
            (Array.isArray(fieldData) ? fieldData : [fieldData]).forEach(
              (item: Record<string, { count: number }>, index: number) => {
                expect(item[connectRelationAt].count).toEqual(
                  Array.isArray(updatedValue)
                    ? updatedValue[index][connectRelationAt].connect!.length
                    : updatedValue[connectRelationAt].connect!.length
                );
              }
            );

            for (const locale of allLocaleCodes) {
              const localeRes = await findCategory({
                where: {
                  documentId,
                  publishedAt: null,
                  locale: { $eq: locale },
                },
                populate: [`${key}.${connectRelationAt}`],
              });

              // Connecting a relation to the default locale should add the
              // equivalent locale relation if it exists to the other locales
              const items: Compo | Compo[] = localeRes[key];
              (Array.isArray(items) ? items : [items]).forEach((item, index) => {
                if (!tagsAvailableIn.includes(locale)) {
                  expect(item[connectRelationAt]).toBeNull();
                } else {
                  expect(item[connectRelationAt]).toEqual(
                    expect.objectContaining({
                      locale,
                      documentId: (Array.isArray(updatedValue) ? updatedValue : [updatedValue])[
                        index
                      ][connectRelationAt].connect![0].documentId,
                    })
                  );
                }
              });
            }
          });
        });
      });
    });

    /**
     * Regression for https://github.com/strapi/strapi/issues/27182
     *
     * Admin create-locale forms initialize required repeatable non-localized
     * components as `[]` (see createDefaultForm). fillNonLocalizedAttributes
     * must treat empty arrays as unset so sibling data is inherited instead of
     * syncing `[]` to every locale.
     */
    describe('Creating a locale with empty non-localized repeatable component (GH#27182)', () => {
      test('preserves default-locale component data when the new locale is saved with an empty array', async () => {
        const createRes = await create('api::category.category', {
          name: 'GH27182 default',
          nonLocalizedRepeatableCompo: [{ name: 'keep-me' }],
        });
        expect(createRes.statusCode).toBe(201);

        const { documentId: docId } = createRes.body.data;

        // Simulate the admin EditView payload when opening a missing locale:
        // required repeatable non-localized components default to [].
        const frRes = await update('api::category.category', docId, {
          locale: 'fr',
          name: 'GH27182 french',
          nonLocalizedRepeatableCompo: [],
        });
        expect(frRes.statusCode).toBe(200);

        const enEntry = await findCategory({
          where: {
            documentId: docId,
            publishedAt: null,
            locale: 'en',
          },
          populate: ['nonLocalizedRepeatableCompo'],
        });

        expect(enEntry.nonLocalizedRepeatableCompo).toEqual([
          expect.objectContaining({ name: 'keep-me' }),
        ]);
      });

      test('copies sibling component data when the new-locale payload omits the non-localized component', async () => {
        const createRes = await create('api::category.category', {
          name: 'GH27182 omit default',
          nonLocalizedRepeatableCompo: [{ name: 'from-sibling' }],
        });
        expect(createRes.statusCode).toBe(201);

        const { documentId: docId } = createRes.body.data;

        const frRes = await update('api::category.category', docId, {
          locale: 'fr',
          name: 'GH27182 omit french',
          // intentionally omit nonLocalizedRepeatableCompo
        });
        expect(frRes.statusCode).toBe(200);

        expect(frRes.body.data.nonLocalizedRepeatableCompo).toEqual([
          expect.objectContaining({ name: 'from-sibling' }),
        ]);

        const enEntry = await findCategory({
          where: {
            documentId: docId,
            publishedAt: null,
            locale: 'en',
          },
          populate: ['nonLocalizedRepeatableCompo'],
        });

        expect(enEntry.nonLocalizedRepeatableCompo).toEqual([
          expect.objectContaining({ name: 'from-sibling' }),
        ]);
      });

      test('keeps relations inside shared components when the new-locale payload omits them', async () => {
        const enTag = data.tags.find((tag) => tag.locale === 'en')!;
        const createRes = await create('api::category.category', {
          name: 'relation in shared compo default',
          nonLocalizedCompo: { name: 'single', tag: { connect: [enTag] } },
          nonLocalizedRepeatableCompo: [{ name: 'repeat', tag: { connect: [enTag] } }],
        });
        expect(createRes.statusCode).toBe(201);

        const { documentId: docId } = createRes.body.data;

        // The admin leaves locked shared fields out when it creates a locale
        const frRes = await update('api::category.category', docId, {
          locale: 'fr',
          name: 'relation in shared compo french',
        });
        expect(frRes.statusCode).toBe(200);

        for (const locale of ['en', 'fr']) {
          const entry = await findCategory({
            where: { documentId: docId, publishedAt: null, locale },
            populate: ['nonLocalizedCompo.tag', 'nonLocalizedRepeatableCompo.tag'],
          });

          const expectedTag = expect.objectContaining({ documentId: enTag.documentId, locale });
          expect(entry.nonLocalizedCompo).toEqual(
            expect.objectContaining({ name: 'single', tag: expectedTag })
          );
          expect(entry.nonLocalizedRepeatableCompo).toEqual([
            expect.objectContaining({ name: 'repeat', tag: expectedTag }),
          ]);
        }
      });

      test('copies the current default-locale draft instead of an older published value', async () => {
        const createRes = await create('api::category.category', {
          name: 'draft source default',
          nonLocalizedRepeatableCompo: [{ name: 'published-value' }],
        });
        expect(createRes.statusCode).toBe(201);

        const { documentId: docId } = createRes.body.data;
        const publishRes = await publish('api::category.category', docId, {
          nonLocalizedRepeatableCompo: [{ name: 'published-value' }],
        });
        expect(publishRes.statusCode).toBe(200);

        const updateRes = await update('api::category.category', docId, {
          nonLocalizedRepeatableCompo: [{ name: 'draft-value' }],
        });
        expect(updateRes.statusCode).toBe(200);

        const frRes = await update('api::category.category', docId, {
          locale: 'fr',
          name: 'draft source french',
          nonLocalizedRepeatableCompo: [],
        });
        expect(frRes.statusCode).toBe(200);
        expect(frRes.body.data.nonLocalizedRepeatableCompo).toEqual([
          expect.objectContaining({ name: 'draft-value' }),
        ]);

        const [enDraft, enPublished] = await Promise.all([
          findCategory({
            where: { documentId: docId, locale: 'en', publishedAt: null },
            populate: ['nonLocalizedRepeatableCompo'],
          }),
          findCategory({
            where: { documentId: docId, locale: 'en', publishedAt: { $notNull: true } },
            populate: ['nonLocalizedRepeatableCompo'],
          }),
        ]);

        expect(enDraft.nonLocalizedRepeatableCompo).toEqual([
          expect.objectContaining({ name: 'draft-value' }),
        ]);
        expect(enPublished.nonLocalizedRepeatableCompo).toEqual([
          expect.objectContaining({ name: 'published-value' }),
        ]);
      });

      test('publishing a new locale keeps published shared trees aligned per status', async () => {
        const createRes = await create('api::category.category', {
          name: 'publish source default',
          nonLocalizedRepeatableCompo: [{ name: 'published-value' }],
        });
        expect(createRes.statusCode).toBe(201);

        const { documentId: docId } = createRes.body.data;
        const publishEn = await publish('api::category.category', docId, {
          nonLocalizedRepeatableCompo: [{ name: 'published-value' }],
        });
        expect(publishEn.statusCode).toBe(200);

        const updateRes = await update('api::category.category', docId, {
          nonLocalizedRepeatableCompo: [{ name: 'draft-value' }],
        });
        expect(updateRes.statusCode).toBe(200);

        const frRes = await update('api::category.category', docId, {
          locale: 'fr',
          name: 'publish source french',
          nonLocalizedRepeatableCompo: [],
        });
        expect(frRes.statusCode).toBe(200);

        const publishFr = await publish('api::category.category', docId, { locale: 'fr' });
        expect(publishFr.statusCode).toBe(200);
        expect(publishFr.body.data.nonLocalizedRepeatableCompo).toEqual([
          expect.objectContaining({ name: 'published-value' }),
        ]);

        const [enDraft, enPublished, frDraft, frPublished] = await Promise.all([
          findCategory({
            where: { documentId: docId, locale: 'en', publishedAt: null },
            populate: ['nonLocalizedRepeatableCompo'],
          }),
          findCategory({
            where: { documentId: docId, locale: 'en', publishedAt: { $notNull: true } },
            populate: ['nonLocalizedRepeatableCompo'],
          }),
          findCategory({
            where: { documentId: docId, locale: 'fr', publishedAt: null },
            populate: ['nonLocalizedRepeatableCompo'],
          }),
          findCategory({
            where: { documentId: docId, locale: 'fr', publishedAt: { $notNull: true } },
            populate: ['nonLocalizedRepeatableCompo'],
          }),
        ]);

        expect(enDraft.nonLocalizedRepeatableCompo).toEqual([
          expect.objectContaining({ name: 'draft-value' }),
        ]);
        expect(frDraft.nonLocalizedRepeatableCompo).toEqual([
          expect.objectContaining({ name: 'draft-value' }),
        ]);
        expect(enPublished.nonLocalizedRepeatableCompo).toEqual([
          expect.objectContaining({ name: 'published-value' }),
        ]);
        expect(frPublished.nonLocalizedRepeatableCompo).toEqual([
          expect.objectContaining({ name: 'published-value' }),
        ]);
      });

      test('publishing the default locale later syncs the draft shared tree to published locales', async () => {
        const createRes = await create('api::category.category', {
          name: 'later publish default',
          nonLocalizedRepeatableCompo: [{ name: 'published-value' }],
        });
        expect(createRes.statusCode).toBe(201);

        const { documentId: docId } = createRes.body.data;
        expect(
          (
            await publish('api::category.category', docId, {
              nonLocalizedRepeatableCompo: [{ name: 'published-value' }],
            })
          ).statusCode
        ).toBe(200);

        expect(
          (
            await update('api::category.category', docId, {
              nonLocalizedRepeatableCompo: [{ name: 'draft-value' }],
            })
          ).statusCode
        ).toBe(200);

        expect(
          (
            await update('api::category.category', docId, {
              locale: 'fr',
              name: 'later publish french',
              nonLocalizedRepeatableCompo: [],
            })
          ).statusCode
        ).toBe(200);

        expect((await publish('api::category.category', docId, { locale: 'fr' })).statusCode).toBe(
          200
        );

        const publishEn = await publish('api::category.category', docId, { locale: 'en' });
        expect(publishEn.statusCode).toBe(200);

        const [enPublished, frPublished] = await Promise.all([
          findCategory({
            where: { documentId: docId, locale: 'en', publishedAt: { $notNull: true } },
            populate: ['nonLocalizedRepeatableCompo'],
          }),
          findCategory({
            where: { documentId: docId, locale: 'fr', publishedAt: { $notNull: true } },
            populate: ['nonLocalizedRepeatableCompo'],
          }),
        ]);

        expect(enPublished.nonLocalizedRepeatableCompo).toEqual([
          expect.objectContaining({ name: 'draft-value' }),
        ]);
        expect(frPublished.nonLocalizedRepeatableCompo).toEqual([
          expect.objectContaining({ name: 'draft-value' }),
        ]);
      });

      test('publishing a new locale together with the default locale publishes the draft shared tree', async () => {
        const created = await documents<Category>(ctx.server, CATEGORY_UID, 'create', {
          data: {
            name: 'batch publish default',
            nonLocalizedRepeatableCompo: [{ name: 'published-value' }],
          },
        });
        const docId = created.documentId;

        await documents(ctx.server, CATEGORY_UID, 'publish', { documentId: docId, locale: 'en' });
        await documents(ctx.server, CATEGORY_UID, 'update', {
          documentId: docId,
          locale: 'it',
          data: { name: 'batch publish italian' },
        });
        await documents(ctx.server, CATEGORY_UID, 'publish', { documentId: docId, locale: 'it' });
        await documents(ctx.server, CATEGORY_UID, 'update', {
          documentId: docId,
          locale: 'en',
          data: { nonLocalizedRepeatableCompo: [{ name: 'draft-value' }] },
        });
        await documents(ctx.server, CATEGORY_UID, 'update', {
          documentId: docId,
          locale: 'fr',
          data: { name: 'batch publish french' },
        });

        await documents(ctx.server, CATEGORY_UID, 'publish', {
          documentId: docId,
          locale: ['en', 'fr'],
        });

        for (const locale of ['en', 'fr']) {
          const published = await findCategory({
            where: { documentId: docId, locale, publishedAt: { $notNull: true } },
            populate: ['nonLocalizedRepeatableCompo'],
          });

          expect(published.nonLocalizedRepeatableCompo).toEqual([
            expect.objectContaining({ name: 'draft-value' }),
          ]);
        }
      });

      test('creating a published locale via the document service inherits the published sibling', async () => {
        const created = await documents<Category>(ctx.server, CATEGORY_UID, 'create', {
          data: {
            name: 'document service default',
            nonLocalizedRepeatableCompo: [{ name: 'published-value' }],
          },
          status: 'published',
        });

        await documents(ctx.server, CATEGORY_UID, 'update', {
          documentId: created.documentId,
          data: {
            nonLocalizedRepeatableCompo: [{ name: 'draft-value' }],
          },
        });

        const frPublished = await documents<Category>(ctx.server, CATEGORY_UID, 'update', {
          documentId: created.documentId,
          locale: 'fr',
          status: 'published',
          populate: ['nonLocalizedRepeatableCompo'],
          data: {
            name: 'document service french',
          },
        });

        expect(frPublished.nonLocalizedRepeatableCompo).toEqual([
          expect.objectContaining({ name: 'published-value' }),
        ]);

        const [enDraft, enPublished] = await Promise.all([
          findCategory({
            where: { documentId: created.documentId, locale: 'en', publishedAt: null },
            populate: ['nonLocalizedRepeatableCompo'],
          }),
          findCategory({
            where: {
              documentId: created.documentId,
              locale: 'en',
              publishedAt: { $notNull: true },
            },
            populate: ['nonLocalizedRepeatableCompo'],
          }),
        ]);

        expect(enDraft.nonLocalizedRepeatableCompo).toEqual([
          expect.objectContaining({ name: 'draft-value' }),
        ]);
        expect(enPublished.nonLocalizedRepeatableCompo).toEqual([
          expect.objectContaining({ name: 'published-value' }),
        ]);
      });
    });

    describe('Creating a locale does not rewrite the other locales', () => {
      const shared = { nonLocalized: 'same', nonLocalizedCompo: { name: 'same' } };

      const findRow = (
        documentId: Data.DocumentID,
        locale: string,
        status: 'draft' | 'published'
      ) =>
        findCategory({
          where: {
            documentId,
            locale,
            publishedAt: status === 'published' ? { $notNull: true } : null,
          },
          populate: ['nonLocalizedCompo'],
        });

      const snapshot = (row: Category) => ({
        updatedAt: new Date(row.updatedAt).getTime(),
        compoId: row.nonLocalizedCompo.id,
      });

      test('leaves the default locale draft and published rows when a new locale copies its shared values', async () => {
        const { documentId } = await documents<Category>(ctx.server, CATEGORY_UID, 'create', {
          locale: 'en',
          data: { name: 'untouched sibling en', ...shared },
          status: 'published',
        });

        const draftBefore = snapshot(await findRow(documentId, 'en', 'draft'));
        const publishedBefore = snapshot(await findRow(documentId, 'en', 'published'));

        await documents<Category>(ctx.server, CATEGORY_UID, 'update', {
          documentId,
          locale: 'fr',
          data: { name: 'untouched sibling fr', ...shared },
        });

        expect(snapshot(await findRow(documentId, 'en', 'draft'))).toEqual(draftBefore);
        expect(snapshot(await findRow(documentId, 'en', 'published'))).toEqual(publishedBefore);
      });

      test('leaves the other locale when a write without a locale creates the default locale row', async () => {
        const { documentId } = await documents<Category>(ctx.server, CATEGORY_UID, 'create', {
          locale: 'fr',
          data: { name: 'no locale fr', ...shared },
        });

        const before = snapshot(await findRow(documentId, 'fr', 'draft'));

        await documents<Category>(ctx.server, CATEGORY_UID, 'update', {
          documentId,
          data: { name: 'no locale en', ...shared },
        });

        expect(await findRow(documentId, 'en', 'draft')).toBeTruthy();
        expect(snapshot(await findRow(documentId, 'fr', 'draft'))).toEqual(before);
      });

      test('leaves the published default locale on the first publish of a new locale', async () => {
        const { documentId } = await documents<Category>(ctx.server, CATEGORY_UID, 'create', {
          locale: 'en',
          data: { name: 'first publish en', ...shared },
          status: 'published',
        });

        await documents<Category>(ctx.server, CATEGORY_UID, 'update', {
          documentId,
          locale: 'fr',
          data: { name: 'first publish fr', ...shared },
        });

        const before = snapshot(await findRow(documentId, 'en', 'published'));

        await documents<Category>(ctx.server, CATEGORY_UID, 'publish', {
          documentId,
          locale: 'fr',
        });

        expect(await findRow(documentId, 'fr', 'published')).toBeTruthy();
        expect(snapshot(await findRow(documentId, 'en', 'published'))).toEqual(before);
      });

      test('still copies a shared value that the new locale changes', async () => {
        const { documentId } = await documents<Category>(ctx.server, CATEGORY_UID, 'create', {
          locale: 'en',
          data: { name: 'changed sibling en', ...shared },
        });

        await documents<Category>(ctx.server, CATEGORY_UID, 'update', {
          documentId,
          locale: 'fr',
          data: { name: 'changed sibling fr', ...shared, nonLocalized: 'changed' },
        });

        expect((await findRow(documentId, 'en', 'draft')).nonLocalized).toBe('changed');
      });
    });

    describe('Updating a locale with status published', () => {
      const sharedValuesByRow = async (documentId: Data.DocumentID) => {
        const rows = await queryDb<Category[]>(ctx.server, CATEGORY_UID, 'findMany', {
          where: { documentId },
          populate: ['nonLocalizedCompo'],
        });

        return Object.fromEntries(
          rows.map((row) => [
            `${row.locale} ${row.publishedAt ? 'published' : 'draft'}`,
            [row.nonLocalized, row.nonLocalizedCompo?.name],
          ])
        );
      };

      test('syncs a shared change to the other locales drafts, so publishing them keeps it', async () => {
        const { documentId } = await documents<Category>(ctx.server, CATEGORY_UID, 'create', {
          locale: 'en',
          data: {
            name: 'status published en',
            nonLocalized: 'before',
            nonLocalizedCompo: { name: 'before' },
          },
          status: 'published',
        });
        await documents(ctx.server, CATEGORY_UID, 'update', {
          documentId,
          locale: 'fr',
          data: { name: 'status published fr' },
          status: 'published',
        });

        await documents(ctx.server, CATEGORY_UID, 'update', {
          documentId,
          locale: 'fr',
          data: { nonLocalized: 'after', nonLocalizedCompo: { name: 'after' } },
          status: 'published',
        });

        const after = ['after', 'after'];

        expect(await sharedValuesByRow(documentId)).toEqual({
          'en draft': after,
          'en published': after,
          'fr draft': after,
          'fr published': after,
        });

        await documents(ctx.server, CATEGORY_UID, 'publish', { documentId, locale: 'en' });

        expect(await sharedValuesByRow(documentId)).toEqual({
          'en draft': after,
          'en published': after,
          'fr draft': after,
          'fr published': after,
        });
      });

      test('syncs the draft of a new locale and keeps the published values it inherits', async () => {
        const { documentId } = await documents<Category>(ctx.server, CATEGORY_UID, 'create', {
          locale: 'en',
          data: { name: 'new locale published en', nonLocalized: 'live' },
          status: 'published',
        });

        await documents(ctx.server, CATEGORY_UID, 'update', {
          documentId,
          locale: 'fr',
          data: { name: 'new locale published fr', nonLocalized: 'edited' },
          status: 'published',
        });

        const rows = await sharedValuesByRow(documentId);

        expect(rows['en draft'][0]).toBe('edited');
        expect(rows['fr draft'][0]).toBe('edited');
        expect(rows['en published'][0]).toBe('live');
        expect(rows['fr published'][0]).toBe('live');
      });
    });

    describe('Creating a locale with a shallow nested non-localized component', () => {
      const nestedProfile = {
        name: 'shared-name',
        mid: {
          heading: 'keep-heading',
          inners: [{ label: 'keep-inner' }],
        },
      };

      test('preserves nested component data when the new locale sends a shallow parent', async () => {
        const createRes = await create('api::category.category', {
          name: 'nested default',
          nestedProfile,
        });
        expect(createRes.statusCode).toBe(201);

        const { documentId: docId } = createRes.body.data;

        // Simulate availableLocales populate that only hydrated the parent component.
        const frRes = await update('api::category.category', docId, {
          locale: 'fr',
          name: 'nested french',
          nestedProfile: { name: 'shared-name' },
        });
        expect(frRes.statusCode).toBe(200);

        expect(frRes.body.data.nestedProfile).toEqual(
          expect.objectContaining({
            name: 'shared-name',
            mid: expect.objectContaining({
              heading: 'keep-heading',
              inners: [expect.objectContaining({ label: 'keep-inner' })],
            }),
          })
        );

        const enEntry = await findCategory({
          where: {
            documentId: docId,
            publishedAt: null,
            locale: 'en',
          },
          populate: ['nestedProfile.mid.inners'],
        });

        expect(enEntry.nestedProfile).toEqual(
          expect.objectContaining({
            name: 'shared-name',
            mid: expect.objectContaining({
              heading: 'keep-heading',
              inners: [expect.objectContaining({ label: 'keep-inner' })],
            }),
          })
        );
      });

      test('preserves nested repeatable data when the new locale sends an empty nested array', async () => {
        const createRes = await create('api::category.category', {
          name: 'nested empty-array default',
          nestedProfile,
        });
        expect(createRes.statusCode).toBe(201);

        const { documentId: docId } = createRes.body.data;

        const frRes = await update('api::category.category', docId, {
          locale: 'fr',
          name: 'nested empty-array french',
          nestedProfile: { name: 'shared-name', mid: { heading: 'keep-heading', inners: [] } },
        });
        expect(frRes.statusCode).toBe(200);

        const enEntry = await findCategory({
          where: {
            documentId: docId,
            publishedAt: null,
            locale: 'en',
          },
          populate: ['nestedProfile.mid.inners'],
        });

        expect(enEntry.nestedProfile.mid.inners).toEqual([
          expect.objectContaining({ label: 'keep-inner' }),
        ]);
      });

      test('includes nested component data in availableLocales when the locale is missing', async () => {
        const createRes = await create('api::category.category', {
          name: 'nested metadata default',
          nestedProfile,
        });
        expect(createRes.statusCode).toBe(201);

        const { documentId: docId } = createRes.body.data;

        const getRes = await rq({
          method: 'GET',
          url: `/content-manager/collection-types/api::category.category/${docId}`,
          qs: { locale: 'fr' },
        });
        expect(getRes.statusCode).toBe(200);
        expect(getRes.body.data).toEqual({});

        const sibling = getRes.body.meta.availableLocales[0];
        expect(sibling.nestedProfile).toEqual(
          expect.objectContaining({
            name: 'shared-name',
            mid: expect.objectContaining({
              heading: 'keep-heading',
              inners: [expect.objectContaining({ label: 'keep-inner' })],
            }),
          })
        );
      });
    });

    describe('Creating a locale with an empty non-localized dynamic zone', () => {
      test('preserves default-locale dynamic zone data when the new locale is saved with an empty array', async () => {
        const createRes = await create('api::category.category', {
          name: 'dz default',
          nonLocalizedDz: [{ __component: 'default.compo', name: 'hero' }],
        });
        expect(createRes.statusCode).toBe(201);

        const { documentId: docId } = createRes.body.data;

        const frRes = await update('api::category.category', docId, {
          locale: 'fr',
          name: 'dz french',
          nonLocalizedDz: [],
        });
        expect(frRes.statusCode).toBe(200);

        expect(frRes.body.data.nonLocalizedDz).toEqual([
          expect.objectContaining({ __component: 'default.compo', name: 'hero' }),
        ]);

        const enEntry = await findCategory({
          where: {
            documentId: docId,
            publishedAt: null,
            locale: 'en',
          },
          populate: ['nonLocalizedDz'],
        });

        expect(enEntry.nonLocalizedDz).toEqual([
          expect.objectContaining({ __component: 'default.compo', name: 'hero' }),
        ]);
      });

      test('includes non-localized dynamic zone data in availableLocales when the locale is missing', async () => {
        const createRes = await create('api::category.category', {
          name: 'dz metadata default',
          nonLocalizedDz: [{ __component: 'default.compo', name: 'hero' }],
        });
        expect(createRes.statusCode).toBe(201);

        const { documentId: docId } = createRes.body.data;

        const getRes = await rq({
          method: 'GET',
          url: `/content-manager/collection-types/api::category.category/${docId}`,
          qs: { locale: 'fr' },
        });
        expect(getRes.statusCode).toBe(200);

        const sibling = getRes.body.meta.availableLocales[0];
        expect(sibling.nonLocalizedDz).toEqual([
          expect.objectContaining({ __component: 'default.compo', name: 'hero' }),
        ]);
      });

      test('preserves nested data from the deeply populated dynamic-zone metadata', async () => {
        const nestedBlock = {
          __component: 'default.outer',
          name: 'shared-name',
          mid: {
            heading: 'keep-heading',
            inners: [{ label: 'keep-inner' }],
          },
        };
        const createRes = await create('api::category.category', {
          name: 'nested dz default',
          nonLocalizedDz: [nestedBlock],
        });
        expect(createRes.statusCode).toBe(201);

        const { documentId: docId } = createRes.body.data;
        const getRes = await rq({
          method: 'GET',
          url: `/content-manager/collection-types/api::category.category/${docId}`,
          qs: { locale: 'fr' },
        });
        expect(getRes.statusCode).toBe(200);
        const availableLocale = getRes.body.meta.availableLocales[0];
        expect(availableLocale.nonLocalizedDz[0].mid.inners).toEqual([
          expect.objectContaining({ label: 'keep-inner' }),
        ]);

        const frRes = await update('api::category.category', docId, {
          locale: 'fr',
          name: 'nested dz french',
          nonLocalizedDz: availableLocale.nonLocalizedDz,
        });
        expect(frRes.statusCode).toBe(200);
        expect(frRes.body.data.nonLocalizedDz[0].mid.inners).toEqual([
          expect.objectContaining({ label: 'keep-inner' }),
        ]);

        const enEntry = await findCategory({
          where: { documentId: docId, locale: 'en', publishedAt: null },
          populate: {
            nonLocalizedDz: {
              on: {
                'default.outer': {
                  populate: ['mid.inners'],
                },
              },
            },
          },
        });
        expect(enEntry.nonLocalizedDz[0].mid.inners).toEqual([
          expect.objectContaining({ label: 'keep-inner' }),
        ]);
      });

      test('does not graft nested data into an explicit dynamic-zone replacement', async () => {
        const createRes = await create('api::category.category', {
          name: 'dz replacement default',
          nonLocalizedDz: [
            {
              __component: 'default.outer',
              name: 'original',
              mid: {
                heading: 'original-heading',
                inners: [{ label: 'original-inner' }],
              },
            },
          ],
        });
        expect(createRes.statusCode).toBe(201);

        const { documentId: docId } = createRes.body.data;
        const replacement = {
          __component: 'default.outer',
          name: 'replacement',
          mid: {
            heading: 'replacement-heading',
            inners: [],
          },
        };

        const frRes = await update('api::category.category', docId, {
          locale: 'fr',
          name: 'dz replacement french',
          nonLocalizedDz: [replacement],
        });
        expect(frRes.statusCode).toBe(200);
        expect(frRes.body.data.nonLocalizedDz).toEqual([
          expect.objectContaining({
            name: 'replacement',
            mid: expect.objectContaining({ inners: [] }),
          }),
        ]);

        const enEntry = await findCategory({
          where: { documentId: docId, locale: 'en', publishedAt: null },
          populate: {
            nonLocalizedDz: {
              on: {
                'default.outer': {
                  populate: ['mid.inners'],
                },
              },
            },
          },
        });
        expect(enEntry.nonLocalizedDz).toEqual([
          expect.objectContaining({
            name: 'replacement',
            mid: expect.objectContaining({ inners: [] }),
          }),
        ]);
      });
    });
  });
});
