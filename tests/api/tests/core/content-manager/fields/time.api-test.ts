import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
let rq: Rq;

const ct = {
  displayName: 'withtime',
  singularName: 'withtime',
  pluralName: 'withtimes',
  attributes: {
    field: {
      type: 'time',
    },
  },
};

describe('Test type time', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-fields-time',
      scaffold(app) {
        scaffoldContentType(app, ct);
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  });

  afterAll(stopAllServers);

  test('Create entry with valid value JSON', async () => {
    const res = await rq.post('/content-manager/collection-types/api::withtime.withtime', {
      body: {
        field: '10:10:57.123',
      },
    });

    expect(res.statusCode).toBe(201);
    expect(res.body.data).toMatchObject({
      field: '10:10:57.123',
    });
  });

  test.each(['00:00:00', '01:03:11.2', '01:03:11.93', '01:03:11.123'])(
    'Accepts multiple time formats %s',
    async (input) => {
      const res = await rq.post('/content-manager/collection-types/api::withtime.withtime', {
        body: {
          field: input,
        },
      });

      expect(res.statusCode).toBe(201);
    }
  );

  test.each(['00.00', '24:11:23', '23:72:11', '12:45:83', 1234, {}, 'test', new Date()])(
    'Throws on invalid time (%s)',
    async (input) => {
      const res = await rq.post('/content-manager/collection-types/api::withtime.withtime', {
        body: {
          field: input,
        },
      });

      expect(res.statusCode).toBe(400);
    }
  );

  test('Reading entry, returns correct value', async () => {
    const res = await rq.get('/content-manager/collection-types/api::withtime.withtime');

    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.body.results)).toBe(true);
    res.body.results.forEach((entry: { field: unknown }) => {
      expect(entry.field).toMatch(/^2[0-3]|[01][0-9]:[0-5][0-9]:[0-5][0-9](.[0-9]{1,3})?$/);
    });
  });

  test('Updating entry sets the right value and format JSON', async () => {
    const res = await rq.post('/content-manager/collection-types/api::withtime.withtime', {
      body: {
        field: '12:11:04',
      },
    });

    const uptimeRes = await rq.put(
      `/content-manager/collection-types/api::withtime.withtime/${res.body.data.documentId}`,
      {
        body: {
          field: '13:45:19.123',
        },
      }
    );

    expect(uptimeRes.statusCode).toBe(200);
    expect(uptimeRes.body.data).toMatchObject({
      documentId: res.body.data.documentId,
      field: '13:45:19.123',
    });
  });
});
