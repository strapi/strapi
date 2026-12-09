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
    sharedText: { type: 'string', pluginOptions: { i18n: { localized: false } } },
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

  // en and fr exist, the shared component links en to itself, and `locale` is published
  const createLinkedDocument = async (locale = '*'): Promise<Data.DocumentID> => {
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
    await strapi.documents(PAGE_UID).publish({ documentId, locale });

    return documentId;
  };

  const getShared = async (
    documentId: Data.DocumentID,
    locale: string,
    status: 'draft' | 'published'
  ) =>
    strapi.documents(PAGE_UID).findOne({
      documentId,
      locale,
      status,
      populate: { shared: { populate: ['page'] } },
    });

  const getStatus = async (documentId: Data.DocumentID, locale: string) => {
    const res = await rq({ method: 'GET', url: `${CM_URL}/${documentId}`, qs: { locale } });

    return res.body.data.status;
  };

  test('Publishing every locale links each published locale to its own row', async () => {
    const documentId = await createLinkedDocument();

    for (const locale of ['en', 'fr']) {
      const published = await getShared(documentId, locale, 'published');
      expect(published.shared.page?.id).toBe(published.id);
      expect(published.shared.page?.locale).toBe(locale);
    }
  });

  test('Publishing one locale keeps the pending draft edits of another locale visible', async () => {
    const documentId = await createLinkedDocument();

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

    // Each published locale still links to its own row
    for (const locale of ['en', 'fr']) {
      const localePublished = await getShared(documentId, locale, 'published');
      expect(localePublished.shared.page?.id).toBe(localePublished.id);
    }
  });

  test('Discarding one locale keeps the pending draft edits of another locale visible', async () => {
    const documentId = await createLinkedDocument();

    await waitForNextSecond();
    await updateLocale(documentId, 'fr', { title: 'fr edited' });
    await updateLocale(documentId, 'en', { title: 'en edited' });
    await waitForNextSecond();

    const frDraftBefore = await getShared(documentId, 'fr', 'draft');

    const discarded = await rq({
      method: 'POST',
      url: `${CM_URL}/${documentId}/actions/discard`,
      qs: { locale: 'en' },
    });
    expect(discarded.statusCode).toBe(200);

    expect(await getStatus(documentId, 'en')).toBe('published');
    expect(await getStatus(documentId, 'fr')).toBe('modified');

    const frDraftAfter = await getShared(documentId, 'fr', 'draft');
    expect(frDraftAfter.updatedAt).toEqual(frDraftBefore.updatedAt);

    const enDraft = await getShared(documentId, 'en', 'draft');
    expect(enDraft.title).toBe('en');
    expect(enDraft.shared.page?.id).toBe(enDraft.id);
  });

  test('The first publish of a second locale drops the shared self-link (known limit)', async () => {
    const documentId = await createLinkedDocument('en');

    const enPublished = await getShared(documentId, 'en', 'published');
    expect(enPublished.shared.page?.id).toBe(enPublished.id);

    const published = await rq({
      method: 'POST',
      url: `${CM_URL}/${documentId}/actions/publish`,
      qs: { locale: 'fr' },
    });
    expect(published.statusCode).toBe(200);

    for (const locale of ['en', 'fr']) {
      const localePublished = await getShared(documentId, locale, 'published');
      expect(localePublished.shared.label).toBe('Self');
      expect(localePublished.shared.page).toBeNull();
    }
  });

  test('Publishing through update syncs a pending shared change to the other published locales', async () => {
    const target = (
      await rq({ method: 'POST', url: CM_URL, qs: { locale: 'en' }, body: { title: 'target' } })
    ).body.data.documentId;
    await updateLocale(target, 'fr', { title: 'target fr' });
    await strapi.documents(PAGE_UID).publish({ documentId: target, locale: '*' });

    const documentId = (
      await rq({ method: 'POST', url: CM_URL, qs: { locale: 'en' }, body: { title: 'en' } })
    ).body.data.documentId;
    await updateLocale(documentId, 'fr', { title: 'fr' });

    const shared = { label: 'a', page: { connect: [{ documentId: target, locale: 'en' }] } };
    await updateLocale(documentId, 'en', { title: 'en', sharedText: 'a', shared });
    await strapi.documents(PAGE_UID).publish({ documentId, locale: '*' });

    // Shared change saved in the en draft only
    await updateLocale(documentId, 'en', {
      title: 'en',
      sharedText: 'b',
      shared: { ...shared, label: 'b' },
    });

    // Publish en through update without changing the shared fields, as REST PUT does
    await strapi.documents(PAGE_UID).update({
      documentId,
      locale: 'en',
      status: 'published',
      data: { title: 'en 2' },
    });

    for (const locale of ['en', 'fr']) {
      const published = await getShared(documentId, locale, 'published');
      expect(published.sharedText).toBe('b');
      expect(published.shared.label).toBe('b');
      expect(published.shared.page?.documentId).toBe(target);
    }
  });
});
