import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldComponent, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';
import type { Data } from '@strapi/types';

import { createContentAPIClient, setupApp, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
let rq: Rq;

const component = {
  displayName: 'somecomponent',
  attributes: {
    name: {
      type: 'string',
    },
  },
};

const ct = {
  displayName: 'withcomponent',
  singularName: 'withcomponent',
  pluralName: 'withcomponents',
  attributes: {
    field: {
      type: 'component',
      component: 'default.somecomponent',
      repeatable: true,
      required: false,
    },
  },
};

type Document = { documentId: Data.DocumentID; field: Array<{ name: string }> };

const createDocument = async (data: Record<string, unknown>) => {
  return rq.post('/', {
    body: { data },
    qs: { populate: ['field'] },
  });
};

const updateDocument = async (id: Data.DocumentID, data: Record<string, unknown>) => {
  return rq.put(`/${id}`, {
    body: { data },
    qs: { populate: ['field'] },
  });
};

const getDocument = async (id: Data.DocumentID) => {
  return rq.get(`/${id}`, {
    qs: { populate: ['field'] },
  });
};

beforeAll(async () => {
  ctx = await setupApp({
    name: 'components-repeatable-order',
    scaffold(app) {
      scaffoldComponent(app, { uid: 'default.somecomponent', ...component });
      scaffoldContentType(app, ct);
    },
    seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
  });

  rq = asRq(createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey }));
  rq.setURLPrefix('/withcomponents');
});

afterAll(stopAllServers);

describe('Given a content type with a repeatable component and two entities created', () => {
  let document1: Document;
  let document2: Document;

  beforeAll(async () => {
    // Create two entities
    const res1 = await createDocument({ field: [{ name: 'field1' }, { name: 'field2' }] });
    document1 = res1.body.data;

    const res2 = await createDocument({ field: [{ name: 'field1' }, { name: 'field2' }] });
    document2 = res2.body.data;
  });

  // TODO V5: Discuss component id update, updating a draft component
  describe.skip('When I update the order of one of the entities components', () => {
    test('Then the order of both entity components is preserved', async () => {
      const updatedDocument1 = await updateDocument(document1.documentId, {
        field: [document1.field[1], document1.field[0]],
      });

      const res = await getDocument(document2.documentId);

      expect(updatedDocument1.body.data.field).toEqual([
        { documentId: expect.anything(), name: 'field2' },
        { documentId: expect.anything(), name: 'field1' },
      ]);
      expect(res.statusCode).toBe(200);
      expect(res.body.data.field).toEqual([
        { documentId: expect.anything(), name: 'field1' },
        { documentId: expect.anything(), name: 'field2' },
      ]);
    });
  });
});
