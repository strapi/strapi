import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldContentType, startServer, stopAllServers } from '@strapi/tests-shared';

// Helpers.
import { createAdminClient, port, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';
import * as form from './utils/generators';

let ctx: TestApp;
let rq: Rq;

// Same app and database: the boot syncs the stored configuration again
const restart = async () => {
  await ctx.server.stop();
  ctx.server = await startServer(ctx.app, { port, database: ctx.database });
  rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
};

// Set a new attribute to form.article
const ct = {
  ...form.article,
  attributes: {
    ...form.article.attributes,
    nonVisible: {
      type: 'string',
      visible: false,
      writable: true,
    },
  },
};

describe('Content Manager - Configuration', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-content-manager-configuration',
      scaffold(app) {
        scaffoldContentType(app, ct);
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  });

  afterAll(stopAllServers);

  test('List and edit layout cannot be empty', async () => {
    const res = await rq({
      url: '/content-manager/content-types/api::article.article/configuration',
      method: 'PUT',
      body: {
        layouts: {
          edit: [],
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

    expect(body.data.contentType.layouts.edit).toStrictEqual([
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
    ]);
    expect(body.data.contentType.layouts.list).toStrictEqual(['id', 'title', 'date', 'author']);
  });

  test('Update list and edit layout (with relation)', async () => {
    const res = await rq({
      url: '/content-manager/content-types/api::article.article/configuration',
      method: 'PUT',
      body: {
        layouts: {
          edit: [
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
                name: 'author',
                size: 6,
              },
            ],
          ],
          list: ['id', 'title', 'author'],
        },
      },
    });
    expect(res.statusCode).toBe(200);

    await restart();

    const { body } = await rq({
      url: '/content-manager/content-types/api::article.article/configuration',
      method: 'GET',
    });
    expect(body.data.contentType.layouts.edit).toStrictEqual([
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
          name: 'author',
          size: 6,
        },
      ],
    ]);
    expect(body.data.contentType.layouts.list).toStrictEqual(['id', 'title', 'author']);
  });

  test('Set non visible attribute as default sort', async () => {
    // Get current config
    const { body } = await rq({
      url: '/content-manager/content-types/api::article.article/configuration',
      method: 'GET',
    });

    // set default sort
    const configuration = structuredClone(body.data);
    configuration.contentType.settings.defaultSortBy = 'nonVisible';

    const res = await rq({
      url: '/content-manager/content-types/api::article.article/configuration',
      method: 'PUT',
      body: { settings: configuration.contentType.settings },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.contentType.settings.defaultSortBy).toBe('nonVisible');
  });

  test('Set relational attribute as default sort', async () => {
    // Get current config
    const { body } = await rq({
      url: '/content-manager/content-types/api::article.article/configuration',
      method: 'GET',
    });

    // set default sort
    const configuration = structuredClone(body.data);
    configuration.contentType.settings.defaultSortBy = 'author[username]';

    const res = await rq({
      url: '/content-manager/content-types/api::article.article/configuration',
      method: 'PUT',
      body: { settings: configuration.contentType.settings },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.contentType.settings.defaultSortBy).toBe('author[username]');
  });
});
