import type { Core, UID } from '@strapi/types';
import { createTestBuilder } from 'api-tests/builder';
import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest } from 'api-tests/request';

/**
 * The admin sends a plugin's URL params (`plugins[spaces][space]=fr`) flattened in the query of
 * every content-manager request (`?space=fr`). Core must accept them on every route, leave them
 * to the plugin, and never filter by them. This pins the server behaviour plugins rely on.
 */
const ARTICLE: UID.CollectionType = 'api::plugin-param-article.plugin-param-article';
const TAG: UID.CollectionType = 'api::plugin-param-tag.plugin-param-tag';

const tag = {
  kind: 'collectionType',
  displayName: 'Plugin param tag',
  singularName: 'plugin-param-tag',
  pluralName: 'plugin-param-tags',
  draftAndPublish: false,
  attributes: {
    name: { type: 'string' },
  },
};

const article = {
  kind: 'collectionType',
  displayName: 'Plugin param article',
  singularName: 'plugin-param-article',
  pluralName: 'plugin-param-articles',
  draftAndPublish: true,
  attributes: {
    title: { type: 'string' },
    tags: { type: 'relation', relation: 'manyToMany', target: TAG },
  },
};

describe('CM API - plugin URL params', () => {
  const builder = createTestBuilder();
  let strapi: Core.Strapi;
  let rq: Awaited<ReturnType<typeof createAuthRequest>>;
  const seenByPlugin: string[] = [];

  beforeAll(async () => {
    await builder.addContentTypes([tag, article]).build();

    strapi = await createStrapiInstance();
    rq = await createAuthRequest({ strapi });

    // Stands in for a plugin that reads its own param from the request
    strapi.documents.use(async (ctx, next) => {
      const space = strapi.requestContext.get()?.query?.space;

      if (ctx.uid === ARTICLE && space) {
        seenByPlugin.push(`${ctx.action}:${space}`);
      }

      return next();
    });
  });

  afterAll(async () => {
    await strapi.db.query(ARTICLE).deleteMany({});
    await strapi.db.query(TAG).deleteMany({});
    await strapi.destroy();
    await builder.cleanup();
  });

  test('every route accepts them, hands them to the plugin and does not filter by them', async () => {
    const red = await strapi.documents(TAG).create({ data: { name: 'Red' } });
    const url = `/content-manager/collection-types/${ARTICLE}`;

    const created = await rq({
      method: 'POST',
      url: `${url}?space=fr`,
      body: { title: 'Hello', tags: { connect: [{ documentId: red.documentId }] } },
    });
    expect(created.statusCode).toBe(201);
    const { documentId } = created.body.data;

    const responses = {
      list: await rq({ method: 'GET', url: `${url}?space=fr` }),
      findOne: await rq({ method: 'GET', url: `${url}/${documentId}?space=fr` }),
      update: await rq({
        method: 'PUT',
        url: `${url}/${documentId}?space=fr`,
        body: { title: 'Hello again' },
      }),
      publish: await rq({
        method: 'POST',
        url: `${url}/${documentId}/actions/publish?space=fr`,
        body: {},
      }),
      availableRelations: await rq({
        method: 'GET',
        url: `/content-manager/relations/${ARTICLE}/tags?space=fr`,
      }),
      // The relations routes do not go through the Document Service: only their status is checked
      existingRelations: await rq({
        method: 'GET',
        url: `/content-manager/relations/${ARTICLE}/${documentId}/tags?space=fr`,
      }),
      // A draft change after the publish, for discard to have something to discard
      updateAfterPublish: await rq({
        method: 'PUT',
        url: `${url}/${documentId}?space=fr`,
        body: { title: 'Hello draft' },
      }),
      discard: await rq({
        method: 'POST',
        url: `${url}/${documentId}/actions/discard?space=fr`,
        body: {},
      }),
      unpublish: await rq({
        method: 'POST',
        url: `${url}/${documentId}/actions/unpublish?space=fr`,
        body: {},
      }),
    };

    for (const [route, res] of Object.entries(responses)) {
      expect({ route, status: res.statusCode }).toEqual({ route, status: 200 });
    }

    // Core does not filter by the param: the entry and its relation are all there
    expect(responses.list.body.results).toHaveLength(1);
    expect(responses.existingRelations.body.results).toHaveLength(1);

    const deleted = await rq({ method: 'DELETE', url: `${url}/${documentId}?space=fr` });
    expect(deleted.statusCode).toBe(200);

    expect(seenByPlugin).toEqual(
      expect.arrayContaining([
        'create:fr',
        'findMany:fr',
        'findOne:fr',
        'update:fr',
        'publish:fr',
        'discardDraft:fr',
        'unpublish:fr',
        'delete:fr',
      ])
    );
  });
});
