import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
let rq: Rq;

const ct = {
  displayName: 'withdatetime',
  singularName: 'withdatetime',
  pluralName: 'withdatetimes',
  attributes: {
    field: {
      type: 'datetime',
    },
  },
};

describe('Test type datetime', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-fields-datetime',
      scaffold(app) {
        scaffoldContentType(app, ct);
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  });

  afterAll(stopAllServers);

  test('Create entry with valid value JSON', async () => {
    const res = await rq.post('/content-manager/collection-types/api::withdatetime.withdatetime', {
      body: {
        field: '2019-08-08T10:10:57.000Z',
      },
    });

    expect(res.statusCode).toBe(201);
    expect(res.body.data).toMatchObject({
      field: '2019-08-08T10:10:57.000Z',
    });
  });

  test('Create entry with timestamp value should be converted to ISO', async () => {
    const now = new Date(2016, 4, 8);

    const res = await rq.post('/content-manager/collection-types/api::withdatetime.withdatetime', {
      body: {
        field: now.getTime(),
      },
    });

    expect(res.statusCode).toBe(201);
    expect(res.body.data).toMatchObject({
      field: now.toISOString(),
    });
  });

  test('Accepts string timestamp', async () => {
    const now = new Date(2000, 0, 1);

    const res = await rq.post('/content-manager/collection-types/api::withdatetime.withdatetime', {
      body: {
        field: `${now.getTime()}`,
      },
    });

    expect(res.statusCode).toBe(201);
    expect(res.body.data).toMatchObject({
      field: now.toISOString(),
    });
  });

  test('Throws on invalid date format', async () => {
    const res = await rq.post('/content-manager/collection-types/api::withdatetime.withdatetime', {
      body: {
        field: 'azdazindoaizdnoainzd',
      },
    });

    expect(res.statusCode).toBe(400);
  });

  test('Reading entry, returns correct value', async () => {
    const res = await rq.get('/content-manager/collection-types/api::withdatetime.withdatetime');

    expect(res.statusCode).toBe(200);
    expect(res.body.pagination).toBeDefined();
    expect(Array.isArray(res.body.results)).toBe(true);
    res.body.results.forEach((entry: { field: string }) => {
      expect(new Date(entry.field).toISOString()).toBe(entry.field);
    });
  });

  test('Updating entry sets the right value and format JSON', async () => {
    const now = new Date(2018, 7, 5);

    const res = await rq.post('/content-manager/collection-types/api::withdatetime.withdatetime', {
      body: {
        field: now.getTime(),
      },
    });

    const newDate = new Date(2017, 10, 23);
    const updateRes = await rq.put(
      `/content-manager/collection-types/api::withdatetime.withdatetime/${res.body.data.documentId}`,
      {
        body: {
          field: newDate,
        },
      }
    );

    expect(updateRes.statusCode).toBe(200);
    expect(updateRes.body.data).toMatchObject({
      documentId: res.body.data.documentId,
      field: newDate.toISOString(),
    });
  });
});
