import type { Core } from '@strapi/types';

import { createStrapiInstance } from 'api-tests/strapi';
import { createContentAPIRequest } from 'api-tests/request';
import { createTestBuilder } from 'api-tests/builder';

/**
 * The `vector` attribute: storage on every database and engine. Nearest-neighbour sorting
 * (`$nearest`) and distance filtering (`$near`) need the Drizzle engine, on postgres or sqlite.
 * MySQL and the Knex engine store vectors but cannot search them.
 */

const UID = 'api::vec-doc.vec-doc';

const model = {
  kind: 'collectionType',
  displayName: 'vec-doc',
  singularName: 'vec-doc',
  pluralName: 'vec-docs',
  draftAndPublish: false,
  attributes: {
    title: { type: 'string' },
    embedding: { type: 'vector', dimensions: 3, vectorIndex: { metric: 'cosine' } },
  },
};

const docs = [
  { title: 'x', embedding: [1, 0, 0] },
  { title: 'y', embedding: [0, 1, 0] },
  { title: 'xy', embedding: [1, 1, 0] },
  { title: 'z', embedding: [0, 0, 1] },
  { title: 'none', embedding: null },
];

const builder = createTestBuilder();
let strapi: Core.Strapi;
let rq: (options: {
  method: string;
  url: string;
  qs?: Record<string, unknown>;
  body?: unknown;
}) => Promise<{ statusCode: number; body: any }>;

const supportsSearch = () => Boolean(strapi.db.orm) && strapi.db.dialect.client !== 'mysql';

const titles = (rows: Array<{ title: string }>) => rows.map((row) => row.title);

describe('Vector attributes', () => {
  beforeAll(async () => {
    await builder.addContentTypes([model]).build();

    strapi = await createStrapiInstance();
    rq = await createContentAPIRequest({ strapi });

    for (const data of docs) {
      await strapi.documents(UID).create({ data } as any);
    }
  });

  afterAll(async () => {
    await strapi.destroy();
    await builder.cleanup();
  });

  test('stores and reads vectors as arrays of numbers', async () => {
    const doc = await strapi.documents(UID).findFirst({ filters: { title: 'xy' } });
    expect(doc?.embedding).toEqual([1, 1, 0]);

    const none = await strapi.documents(UID).findFirst({ filters: { title: 'none' } });
    expect(none?.embedding).toBeNull();
  });

  test('rejects a vector with the wrong number of dimensions', async () => {
    await expect(
      strapi.documents(UID).create({ data: { title: 'bad', embedding: [1, 2] } } as any)
    ).rejects.toThrow();

    const res = await rq({
      method: 'POST',
      url: '/vec-docs',
      body: { data: { title: 'bad', embedding: [1, 'a', 3] } },
    });
    expect(res.statusCode).toBe(400);
  });

  test('sorts by distance with $nearest', async () => {
    if (!supportsSearch()) {
      await expect(
        strapi.documents(UID).findMany({ sort: { embedding: { $nearest: [1, 0.1, 0] } } } as any)
      ).rejects.toThrow(/not supported|Drizzle query engine/);
      return;
    }

    const nearest = await strapi.documents(UID).findMany({
      sort: { embedding: { $nearest: [1, 0.1, 0] } },
      filters: { embedding: { $notNull: true } },
      limit: 2,
    } as any);
    expect(titles(nearest)).toEqual(['x', 'xy']);

    const l2 = await strapi.documents(UID).findMany({
      sort: { embedding: { $nearest: { vector: [0, 0, 0.9], metric: 'l2' } } },
      filters: { embedding: { $notNull: true } },
      limit: 1,
    } as any);
    expect(titles(l2)).toEqual(['z']);
  });

  test('filters by distance with $near', async () => {
    if (!supportsSearch()) {
      return;
    }

    const near = await strapi.documents(UID).findMany({
      filters: { embedding: { $near: { vector: [0, 1, 0], distance: 0.5 } } },
      sort: 'title',
    } as any);
    expect(titles(near)).toEqual(['xy', 'y']);
  });

  test('searches through the Content API', async () => {
    if (!supportsSearch()) {
      return;
    }

    const res = await rq({
      method: 'GET',
      url: '/vec-docs',
      qs: {
        sort: { embedding: { $nearest: [0, 1, 0.1] } },
        filters: { embedding: { $notNull: true } },
        pagination: { limit: 2 },
      },
    });

    expect(res.statusCode).toBe(200);
    expect(titles(res.body.data)).toEqual(['y', 'xy']);
  });

  test('answers a malformed vector query with a 400', async () => {
    if (!supportsSearch()) {
      return;
    }

    const res = await rq({
      method: 'GET',
      url: '/vec-docs',
      qs: { filters: { embedding: { $near: { vector: [1, 0], distance: 0.5 } } } },
    });

    expect(res.statusCode).toBe(400);
  });
});
