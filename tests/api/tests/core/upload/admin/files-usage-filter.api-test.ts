import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  runInServer,
  scaffoldComponent,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, fixture, type Rq, type RqResponse } from '../utils/upload-files';

/**
 * The `isUsed` filter of the admin files list, gated by the `unstableMediaLibraryAssetUsage`
 * future flag. An asset is used when any entry references it through a media field, directly
 * or inside a component or a dynamic zone, whatever the entry status or locale.
 */
const FUTURE_FLAG = 'features.future.unstableMediaLibraryAssetUsage';
const ARTICLE_UID: UID.ContentType = 'api::usage-article.usage-article';
const COMPONENT_UID: UID.Component = 'default.usage-media';

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'upload-files-usage-filter',
    scaffold(app) {
      scaffoldComponent(app, {
        uid: COMPONENT_UID,
        displayName: 'usage-media',
        attributes: {
          image: { type: 'media', multiple: false },
        },
      });
      scaffoldContentType(app, {
        singularName: 'usage-article',
        pluralName: 'usage-articles',
        displayName: 'Usage article',
        draftAndPublish: true,
        pluginOptions: { i18n: { localized: true } },
        attributes: {
          title: { type: 'string', pluginOptions: { i18n: { localized: true } } },
          cover: { type: 'media', multiple: false, pluginOptions: { i18n: { localized: true } } },
          block: {
            type: 'component',
            component: COMPONENT_UID,
            pluginOptions: { i18n: { localized: true } },
          },
          sections: {
            type: 'dynamiczone',
            components: [COMPONENT_UID],
            pluginOptions: { i18n: { localized: true } },
          },
        },
      });
      scaffoldServerScript(app, path.join(__dirname, 'server/files-usage-filter.js'));
    },
  });
});

afterAll(stopAllServers);

describe('Upload admin API - files usage filter', () => {
  let rq: Rq;

  // file name -> file id
  const files: Record<string, Data.ID> = {};

  const setFutureFlag = (value: boolean) =>
    runInServer(ctx.server, 'files-usage-filter', 'setConfig', { path: FUTURE_FLAG, value });

  const upload = async (name: string, fixtureName: string) => {
    const res = await rq({
      method: 'POST',
      url: '/upload',
      formData: {
        files: fixture(fixtureName),
        fileInfo: JSON.stringify({ name }),
      },
    });
    expect(res.statusCode).toBe(201);

    files[name] = res.body[0].id;
  };

  /**
   * Filters the way the Media Library list does: a folder scope followed by the list filters,
   * all in the top-level `$and`. The `id` clause keeps the files of other suites out.
   */
  const findFiles = (clauses: Record<string, unknown>[], qs: Record<string, unknown> = {}) =>
    rq({
      method: 'GET',
      url: '/upload/files',
      qs: {
        sort: 'id:asc',
        ...qs,
        filters: {
          $and: [
            { folder: { id: { $null: true } } },
            { id: { $in: Object.values(files) } },
            ...clauses,
          ],
        },
      },
    });

  const names = (res: RqResponse) =>
    res.body.results.map(({ name }: { name: string }) => name).sort();

  beforeAll(async () => {
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    const locale = await rq({
      method: 'POST',
      url: '/i18n/locales',
      body: { code: 'fr', name: 'French (fr)', isDefault: false },
    });
    expect(locale.statusCode).toBe(200);

    await upload('direct.jpg', 'rec.jpg');
    await upload('component.jpg', 'rec.jpg');
    await upload('dynamic-zone.jpg', 'rec.jpg');
    await upload('draft-only.jpg', 'rec.jpg');
    await upload('french-only.jpg', 'rec.jpg');
    await upload('unused.jpg', 'rec.jpg');
    await upload('unused.pdf', 'rec.pdf');

    const published = await documents<{ documentId: Data.DocumentID }>(
      ctx.server,
      ARTICLE_UID,
      'create',
      {
        locale: 'en',
        data: {
          title: 'Published',
          cover: files['direct.jpg'],
          block: { image: files['component.jpg'] },
          sections: [{ __component: COMPONENT_UID, image: files['dynamic-zone.jpg'] }],
        },
      }
    );
    await documents(ctx.server, ARTICLE_UID, 'publish', {
      documentId: published.documentId,
      locale: 'en',
    });

    await documents(ctx.server, ARTICLE_UID, 'create', {
      locale: 'en',
      data: { title: 'Draft', cover: files['draft-only.jpg'] },
    });

    await documents(ctx.server, ARTICLE_UID, 'create', {
      locale: 'fr',
      data: { title: 'Brouillon', cover: files['french-only.jpg'] },
    });
  });

  describe('with the future flag off', () => {
    beforeAll(async () => {
      await setFutureFlag(false);
    });

    test('ignores isUsed like any unknown key', async () => {
      const res = await findFiles([{ isUsed: { $eq: true } }]);

      expect(res.statusCode).toBe(200);
      expect(res.body.pagination.total).toBe(7);
    });
  });

  describe('with the future flag on', () => {
    beforeAll(async () => {
      await setFutureFlag(true);
    });

    test('returns only the used assets, wherever they are referenced from', async () => {
      const res = await findFiles([{ isUsed: { $eq: true } }]);

      expect(res.statusCode).toBe(200);
      expect(names(res)).toEqual([
        'component.jpg',
        'direct.jpg',
        'draft-only.jpg',
        'dynamic-zone.jpg',
        'french-only.jpg',
      ]);
    });

    test('returns only the unused assets', async () => {
      const res = await findFiles([{ isUsed: { $ne: true } }]);

      expect(res.statusCode).toBe(200);
      expect(names(res)).toEqual(['unused.jpg', 'unused.pdf']);
    });

    test('combines with the type filter', async () => {
      const res = await findFiles([{ isUsed: { $eq: false } }, { mime: { $contains: 'image' } }]);

      expect(res.statusCode).toBe(200);
      expect(names(res)).toEqual(['unused.jpg']);
    });

    test('paginates the filtered assets', async () => {
      const res = await findFiles([{ isUsed: { $eq: true } }], { page: 2, pageSize: 2 });

      expect(res.statusCode).toBe(200);
      expect(res.body.results).toHaveLength(2);
      expect(res.body.pagination).toEqual({ page: 2, pageSize: 2, pageCount: 3, total: 5 });
    });

    test('returns every asset when isUsed is not given', async () => {
      const res = await findFiles([]);

      expect(res.statusCode).toBe(200);
      expect(res.body.pagination.total).toBe(7);
    });

    test('accepts isUsed as the only filter, as a global search sends it', async () => {
      const res = await rq({
        method: 'GET',
        url: '/upload/files',
        qs: { pageSize: 100, filters: { $and: [{ isUsed: { $eq: true } }] } },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.results.map(({ id }: { id: Data.ID }) => id)).toEqual(
        expect.arrayContaining(
          [
            'component.jpg',
            'direct.jpg',
            'draft-only.jpg',
            'dynamic-zone.jpg',
            'french-only.jpg',
          ].map((name) => files[name])
        )
      );
    });

    test('rejects an unsupported operator', async () => {
      const res = await findFiles([{ isUsed: { $in: [true] } }]);

      expect(res.statusCode).toBe(400);
    });

    test('rejects isUsed outside of the top-level $and', async () => {
      const res = await findFiles([{ $or: [{ isUsed: { $eq: true } }, { name: 'unused.jpg' }] }]);

      expect(res.statusCode).toBe(400);
    });
  });
});
