import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
let rq: Rq;

const ct = {
  displayName: 'withrichtext',
  singularName: 'withrichtext',
  pluralName: 'withrichtexts',
  attributes: {
    field: {
      type: 'richtext',
    },
  },
};

describe('Test type richtext', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-fields-richtext',
      scaffold(app) {
        scaffoldContentType(app, ct);
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  });

  afterAll(stopAllServers);

  test('Creates an entry with JSON', async () => {
    const res = await rq.post('/content-manager/collection-types/api::withrichtext.withrichtext', {
      body: {
        field: 'Some\ntext',
      },
    });

    expect(res.statusCode).toBe(201);
    expect(res.body.data).toMatchObject({
      field: 'Some\ntext',
    });
  });

  test('Reading entry, returns correct value', async () => {
    const res = await rq.get('/content-manager/collection-types/api::withrichtext.withrichtext');

    expect(res.statusCode).toBe(200);
    expect(res.body.pagination).toBeDefined();
    expect(Array.isArray(res.body.results)).toBe(true);
    res.body.results.forEach((entry: { field: unknown }) => {
      expect(entry.field).toEqual(expect.any(String));
    });
  });

  test('Updating entry with JSON sets the right value and format', async () => {
    const res = await rq.post('/content-manager/collection-types/api::withrichtext.withrichtext', {
      body: { field: 'Some \ntext' },
    });

    const updateRes = await rq.put(
      `/content-manager/collection-types/api::withrichtext.withrichtext/${res.body.data.documentId}`,
      {
        body: { field: 'Updated \nstring' },
      }
    );
    expect(updateRes.statusCode).toBe(200);
    expect(updateRes.body.data).toMatchObject({
      documentId: res.body.data.documentId,
      field: 'Updated \nstring',
    });
  });
});
