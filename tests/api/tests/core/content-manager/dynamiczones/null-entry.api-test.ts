import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldComponent, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
let rq: Rq;

const models = {
  related: {
    displayName: 'dz-null-related',
    singularName: 'dz-null-related',
    pluralName: 'dz-null-relateds',
    attributes: {
      name: {
        type: 'string',
        required: true,
      },
    },
  },
  ticketCard: {
    uid: 'default.dz-null-ticket-card',
    displayName: 'dz-null-ticket-card',
    attributes: {
      valuePerPerson: {
        type: 'relation',
        relation: 'oneToOne',
        target: 'api::dz-null-related.dz-null-related',
      },
    },
  },
  richText: {
    uid: 'default.dz-null-rich-text',
    displayName: 'dz-null-rich-text',
    attributes: {
      body: {
        type: 'text',
      },
    },
  },
  ct: {
    displayName: 'withdznullentry',
    singularName: 'withdznullentry',
    pluralName: 'withdznullentries',
    attributes: {
      title: {
        type: 'string',
      },
      content: {
        type: 'dynamiczone',
        components: ['default.dz-null-rich-text', 'default.dz-null-ticket-card'],
      },
    },
  },
};

describe('CM API - null dynamic zone entry', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-dynamiczones-null-entry',
      scaffold(app) {
        scaffoldContentType(app, models.related);
        scaffoldComponent(app, models.richText);
        scaffoldComponent(app, models.ticketCard);
        scaffoldContentType(app, models.ct);
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    rq.setURLPrefix('/content-manager/collection-types/api::withdznullentry.withdznullentry');
  });

  afterAll(stopAllServers);

  test('create returns validation error when a dynamic zone slot is null (#24303)', async () => {
    const res = await rq({
      method: 'POST',
      url: '/',
      body: {
        title: 'Museum structure',
        content: [
          null,
          {
            __component: 'default.dz-null-rich-text',
            body: 'Intro',
          },
        ],
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({
      data: null,
      error: {
        status: 400,
        name: 'ValidationError',
        details: {
          errors: expect.arrayContaining([
            expect.objectContaining({
              path: ['content', '0'],
              name: 'ValidationError',
              message: 'content[0] must be a `object` type, but the final value was: `null`.',
            }),
          ]),
        },
      },
    });
  });

  test('update returns validation error when a dynamic zone slot is null (#24303)', async () => {
    const createRes = await rq({
      method: 'POST',
      url: '/',
      body: {
        title: 'Seed entry',
        content: [
          {
            __component: 'default.dz-null-rich-text',
            body: 'Seed',
          },
        ],
      },
    });

    expect(createRes.statusCode).toBe(201);

    const res = await rq({
      method: 'PUT',
      url: `/${createRes.body.data.documentId}`,
      body: {
        title: 'Museum structure',
        content: [
          null,
          {
            __component: 'default.dz-null-ticket-card',
          },
        ],
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({
      data: null,
      error: {
        status: 400,
        name: 'ValidationError',
        details: {
          errors: expect.arrayContaining([
            expect.objectContaining({
              path: ['content', '0'],
              name: 'ValidationError',
              message: 'content[0] must be a `object` type, but the final value was: `null`.',
            }),
          ]),
        },
      },
    });
  });
});
