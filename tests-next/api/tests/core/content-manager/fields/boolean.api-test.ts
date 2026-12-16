import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
let rq: Rq;

const ct = {
  displayName: 'withboolean',
  singularName: 'withboolean',
  pluralName: 'withbooleans',
  attributes: {
    field: {
      type: 'boolean',
    },
  },
};

describe('Test type boolean', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-fields-boolean',
      scaffold(app) {
        scaffoldContentType(app, ct);
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  });

  afterAll(stopAllServers);

  test('Create entry with value input JSON', async () => {
    const res = await rq.post('/content-manager/collection-types/api::withboolean.withboolean', {
      body: {
        field: true,
      },
    });

    expect(res.statusCode).toBe(201);
    expect(res.body.data).toMatchObject({
      field: true,
    });
  });

  test('Throws on invalid boolean value', async () => {
    const res = await rq.post('/content-manager/collection-types/api::withboolean.withboolean', {
      body: { field: 'random' },
    });

    expect(res.statusCode).toBe(400);
  });

  test('Convert integer to boolean value', async () => {
    let res = await rq.post('/content-manager/collection-types/api::withboolean.withboolean', {
      body: { field: 1 },
    });

    expect(res.statusCode).toBe(201);
    expect(res.body.data).toMatchObject({
      field: true,
    });

    res = await rq.post('/content-manager/collection-types/api::withboolean.withboolean', {
      body: { field: 0 },
    });

    expect(res.statusCode).toBe(201);
    expect(res.body.data).toMatchObject({
      field: false,
    });
  });

  test('Reading entry, returns correct value', async () => {
    const res = await rq.get('/content-manager/collection-types/api::withboolean.withboolean');

    expect(res.statusCode).toBe(200);
    expect(res.body.pagination).toBeDefined();
    expect(Array.isArray(res.body.results)).toBe(true);
    res.body.results.forEach((entry: { field: unknown }) => {
      expect(entry.field).toEqual(expect.any(Boolean));
    });
  });

  test('Updating entry sets the right value and format', async () => {
    const res = await rq.post('/content-manager/collection-types/api::withboolean.withboolean', {
      body: {
        field: true,
      },
    });

    const updateRes = await rq.put(
      `/content-manager/collection-types/api::withboolean.withboolean/${res.body.data.documentId}`,
      {
        body: {
          field: false,
        },
      }
    );

    expect(updateRes.statusCode).toBe(200);
    expect(updateRes.body.data).toMatchObject({
      documentId: res.body.data.documentId,
      field: false,
    });
  });

  test('Clearing boolean field should set it to null', async () => {
    const res = await rq.post('/content-manager/collection-types/api::withboolean.withboolean', {
      body: {
        field: true,
      },
    });

    const updateRes = await rq.put(
      `/content-manager/collection-types/api::withboolean.withboolean/${res.body.data.documentId}`,
      {
        body: {
          field: null,
        },
      }
    );

    expect(updateRes.statusCode).toBe(200);
    expect(updateRes.body.data).toMatchObject({
      documentId: res.body.data.documentId,
      field: null,
    });
  });
});
