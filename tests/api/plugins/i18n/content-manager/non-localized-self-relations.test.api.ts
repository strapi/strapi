import type { Data, UID } from '@strapi/types';

import { createTestBuilder } from 'api-tests/builder';
import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest } from 'api-tests/request';
import modelsUtils from 'api-tests/models';

const PAGE_UID: UID.ContentType = 'api::page.page';
const CM_URL = `/content-manager/collection-types/${PAGE_UID}`;

const builder = createTestBuilder();
let strapi: any;
let rq: any;

const pageLink = (withRelations = false) => ({
  displayName: 'page-link',
  category: 'default',
  attributes: {
    label: { type: 'string' },
    ...(withRelations
      ? { page: { type: 'relation', relation: 'oneToOne', target: PAGE_UID } }
      : {}),
  },
});

const page = {
  displayName: 'page',
  singularName: 'page',
  pluralName: 'pages',
  kind: 'collectionType',
  draftAndPublish: true,
  pluginOptions: { i18n: { localized: true } },
  attributes: {
    title: { type: 'string', pluginOptions: { i18n: { localized: true } } },
    shared: {
      type: 'component',
      repeatable: false,
      component: 'default.page-link',
      pluginOptions: { i18n: { localized: false } },
    },
  },
};

// Separates the updatedAt values the Content Manager status compares
const waitForNextSecond = () => new Promise((resolve) => setTimeout(resolve, 1100));

const updateLocale = async (
  documentId: Data.DocumentID,
  locale: string,
  body: Record<string, unknown>
) => {
  const res = await rq({ method: 'PUT', url: `${CM_URL}/${documentId}`, qs: { locale }, body });

  expect(res.statusCode).toBe(200);
};

describe('i18n - Self-relation in a non-localized component with Draft & Publish', () => {
  beforeAll(async () => {
    await builder
      .addComponent(pageLink(false))
      .addContentType(page)
      .addFixtures('plugin::i18n.locale', [{ name: 'French', code: 'fr' }])
      .build();

    // The component targets the content type that uses it, so add its relation once both exist
    await modelsUtils.modifyComponent(pageLink(true));

    strapi = await createStrapiInstance();
    rq = await createAuthRequest({ strapi });
  });

  afterAll(async () => {
    await strapi.db.query('plugin::i18n.locale').deleteMany({ where: { code: { $ne: 'en' } } });

    await strapi.destroy();
    await builder.cleanup();
  });

  test('Publishing one locale keeps the pending draft edits of another locale visible', async () => {
    const created = await rq({
      method: 'POST',
      url: CM_URL,
      qs: { locale: 'en' },
      body: { title: 'en' },
    });
    expect(created.statusCode).toBe(201);
    const documentId: Data.DocumentID = created.body.data.documentId;

    await updateLocale(documentId, 'fr', { title: 'fr' });
    await updateLocale(documentId, 'en', {
      title: 'en',
      shared: { label: 'Self', page: { connect: [{ documentId, locale: 'en' }] } },
    });
    await strapi.documents(PAGE_UID).publish({ documentId, locale: '*' });

    await waitForNextSecond();
    await updateLocale(documentId, 'fr', { title: 'fr edited' });
    await waitForNextSecond();

    const published = await rq({
      method: 'POST',
      url: `${CM_URL}/${documentId}/actions/publish`,
      qs: { locale: 'en' },
    });
    expect(published.statusCode).toBe(200);

    const fr = await rq({ method: 'GET', url: `${CM_URL}/${documentId}`, qs: { locale: 'fr' } });
    expect(fr.body.data.title).toBe('fr edited');
    expect(fr.body.data.status).toBe('modified');

    // The self-relation is still kept on the published entry
    const enPublished = await strapi.documents(PAGE_UID).findOne({
      documentId,
      locale: 'en',
      status: 'published',
      populate: { shared: { populate: ['page'] } },
    });
    expect(enPublished.shared.page?.id).toBe(enPublished.id);
  });
});
