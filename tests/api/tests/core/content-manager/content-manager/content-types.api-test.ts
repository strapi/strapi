import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldContentType, startServer, stopAllServers } from '@strapi/tests-shared';

// Helpers.
import { createAdminClient, port, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';
import * as form from './utils/generators';

type Layout = Array<Array<{ name: string; size: number }>>;

// lodash's `merge` for layouts: the rows, and the fields of a row, are merged by index
const merge = (target: Layout, ...sources: Layout[]): Layout => {
  for (const source of sources) {
    source.forEach((row, i) => {
      target[i] = target[i] ?? [];
      row.forEach((field, j) => {
        target[i][j] = { ...target[i][j], ...field };
      });
    });
  }
  return target;
};

let ctx: TestApp;
let rq: Rq;

// Same app and database: the boot syncs the stored configuration again
const restart = async () => {
  await ctx.server.stop();
  ctx.server = await startServer(ctx.app, { port, database: ctx.database });
  rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
};

const FIXTURE_DEFAULT_LAYOUT: Layout = [
  [
    {
      name: 'title',
      size: 6,
    },
    {
      name: 'date',
      size: 4,
    },
  ],
  [
    {
      name: 'jsonField',
      size: 12,
    },
  ],
  [
    {
      name: 'content',
      size: 12,
    },
  ],
  [
    {
      name: 'author',
      size: 6,
    },
  ],
];

describe('Content Manager - Update Layout', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-content-manager-content-types',
      scaffold(app) {
        scaffoldContentType(app, form.article);
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  });

  afterAll(stopAllServers);

  test('Fetch default layout', async () => {
    const { body } = await rq({
      url: '/content-manager/content-types/api::article.article/configuration',
      method: 'GET',
    });

    expect(body.data.contentType.layouts.edit).toStrictEqual(FIXTURE_DEFAULT_LAYOUT);
  });

  test('Update field size', async () => {
    const transformation = [
      [
        {
          name: 'title',
          size: 8,
        },

        {
          name: 'date',
          size: 4,
        },
      ],
    ];
    const payload = merge([], FIXTURE_DEFAULT_LAYOUT, transformation);

    const res = await rq({
      url: '/content-manager/content-types/api::article.article/configuration',
      method: 'PUT',
      body: {
        layouts: {
          edit: payload,
          list: [],
        },
      },
    });
    expect(res.statusCode).toBe(200);

    const { body } = await rq({
      url: '/content-manager/content-types/api::article.article/configuration',
      method: 'GET',
    });

    const expectation = merge([], FIXTURE_DEFAULT_LAYOUT, transformation);

    expect(body.data.contentType.layouts.edit).toStrictEqual(expectation);
  });

  test('Update field size with server restart and invalid JSON size', async () => {
    const transformation = [
      [
        {
          name: 'title',
          size: 8,
        },

        {
          name: 'date',
          size: 4,
        },
      ],

      [
        {
          name: 'jsonField',
          size: 6,
        },
      ],
    ];
    const payload = merge([], FIXTURE_DEFAULT_LAYOUT, transformation);

    const res = await rq({
      url: '/content-manager/content-types/api::article.article/configuration',
      method: 'PUT',
      body: {
        layouts: {
          edit: payload,
          list: [],
        },
      },
    });
    expect(res.statusCode).toBe(200);

    await restart();

    const { body } = await rq({
      url: '/content-manager/content-types/api::article.article/configuration',
      method: 'GET',
    });

    const expectation = [
      [
        {
          name: 'title',
          size: 8,
        },

        {
          name: 'date',
          size: 4,
        },
      ],

      [
        {
          name: 'content',
          size: 12,
        },
      ],
      [
        {
          name: 'author',
          size: 6,
        },
      ],

      [
        {
          name: 'jsonField',
          size: 12,
        },
      ],
    ];

    expect(body.data.contentType.layouts.edit).toStrictEqual(expectation);
  });

  test('Update field size with server restart and invalid date size', async () => {
    const transformation = [
      [
        {
          name: 'title',
          size: 12,
        },

        {
          name: 'date',
          size: 14,
        },
      ],
    ];
    const payload = merge([], FIXTURE_DEFAULT_LAYOUT, transformation);

    const res = await rq({
      url: '/content-manager/content-types/api::article.article/configuration',
      method: 'PUT',
      body: {
        layouts: {
          edit: payload,
          list: [],
        },
      },
    });
    expect(res.statusCode).toBe(200);

    await restart();

    const { body } = await rq({
      url: '/content-manager/content-types/api::article.article/configuration',
      method: 'GET',
    });

    const expectation = [
      [
        {
          name: 'title',
          size: 12,
        },
      ],
      [
        {
          name: 'jsonField',
          size: 12,
        },
      ],
      [
        {
          name: 'content',
          size: 12,
        },
      ],

      [
        {
          name: 'author',
          size: 6,
        },
        {
          name: 'date',
          size: 4,
        },
      ],
    ];

    expect(body.data.contentType.layouts.edit).toStrictEqual(expectation);
  });
});
