import type { UID } from '@strapi/types';
import { afterAll, beforeAll, expect, test } from 'vitest';

import { documents, queryDb, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { STAGE_MODEL_UID, WORKFLOW_MODEL_UID, ENTITY_STAGE_ATTRIBUTE } from './constants';
import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';

const articleUid: UID.ContentType = 'api::article.article';
const localized = { i18n: { localized: true } };

type Entry = { documentId: string; [key: string]: any };

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'rw-locales',
    scaffold(app) {
      scaffoldContentType(app, {
        singularName: 'article',
        draftAndPublish: true,
        pluginOptions: localized,
        attributes: {
          title: { type: 'string', pluginOptions: localized },
        },
      });
    },
  });
});

afterAll(stopAllServers);

describeIfFeature(
  'review-workflows',
  () => ctx?.server,
  'Review workflows - Locales',
  () => {
    let rq: Client;
    let defaultStage: any;
    let secondStage: any;

    const getStage = async (documentId: string, locale: string) => {
      const entry = await queryDb<Entry | null>(ctx.server, articleUid, 'findOne', {
        where: { documentId, locale, publishedAt: null },
        populate: [ENTITY_STAGE_ATTRIBUTE],
      });

      return entry?.[ENTITY_STAGE_ATTRIBUTE];
    };

    beforeAll(async () => {
      rq = await createAdminClient(ctx.server, SUPER_ADMIN);

      await rq.post('/i18n/locales', {
        body: { code: 'fr', name: 'French (fr)', isDefault: false },
      });

      defaultStage = await queryDb(ctx.server, STAGE_MODEL_UID, 'create', {
        data: { name: 'Stage' },
      });
      secondStage = await queryDb(ctx.server, STAGE_MODEL_UID, 'create', {
        data: { name: 'Stage 2' },
      });
      await queryDb(ctx.server, WORKFLOW_MODEL_UID, 'create', {
        data: {
          contentTypes: [articleUid],
          name: 'workflow',
          stages: [defaultStage.id, secondStage.id],
        },
      });
    });

    test('A locale created through a Content Manager update gets the default stage', async () => {
      const { body: created } = await rq.post(`/content-manager/collection-types/${articleUid}`, {
        body: { title: 'Article EN' },
      });
      const { documentId } = created.data;

      const res = await rq.put(`/content-manager/collection-types/${articleUid}/${documentId}`, {
        body: { title: 'Article FR' },
        query: { locale: 'fr' },
      });

      expect(res.status).toBe(200);
      expect(res.body.data.locale).toBe('fr');
      expect(await getStage(documentId, 'fr')).toMatchObject({ id: defaultStage.id });
    });

    test('A locale created through a document service update gets the default stage', async () => {
      const created = await documents<Entry>(ctx.server, articleUid, 'create', {
        data: { title: 'Article EN' },
      });

      await documents(ctx.server, articleUid, 'update', {
        documentId: created.documentId,
        locale: 'fr',
        data: { title: 'Article FR' },
      });

      expect(await getStage(created.documentId, 'fr')).toMatchObject({ id: defaultStage.id });
    });

    test('An update of an existing locale keeps its stage', async () => {
      const created = await documents<Entry>(ctx.server, articleUid, 'create', {
        data: { title: 'Article EN', [ENTITY_STAGE_ATTRIBUTE]: secondStage.id },
      });

      await documents(ctx.server, articleUid, 'update', {
        documentId: created.documentId,
        locale: 'en',
        data: { title: 'Article EN updated' },
      });

      expect(await getStage(created.documentId, 'en')).toMatchObject({ id: secondStage.id });
    });

    test('Every locale of a duplicate in all locales starts at the default stage', async () => {
      const created = await documents<Entry>(ctx.server, articleUid, 'create', {
        data: { title: 'Article EN' },
      });
      await documents(ctx.server, articleUid, 'update', {
        documentId: created.documentId,
        locale: 'fr',
        data: { title: 'Article FR' },
      });
      for (const locale of ['en', 'fr']) {
        await queryDb(ctx.server, articleUid, 'update', {
          where: { documentId: created.documentId, locale, publishedAt: null },
          data: { [ENTITY_STAGE_ATTRIBUTE]: secondStage.id },
        });
        expect(await getStage(created.documentId, locale)).toMatchObject({ id: secondStage.id });
      }

      const res = await rq.post(
        `/content-manager/collection-types/${articleUid}/auto-clone/${created.documentId}/all-locales`,
        { body: {} }
      );

      expect(res.status).toBe(200);
      const { documentId } = res.body.data;
      expect(await getStage(documentId, 'en')).toMatchObject({ id: defaultStage.id });
      expect(await getStage(documentId, 'fr')).toMatchObject({ id: defaultStage.id });
    });
  }
);
