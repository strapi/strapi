import { setTimeout } from 'node:timers/promises';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  scaffoldComponent,
  scaffoldContentType,
  stopAllServers,
} from '@strapi/tests-shared';

import {
  createAdminClient,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type TestApp,
} from '../../../helpers';

const PAGE_UID: UID.ContentType = 'api::page.page';
const CM_URL = `/content-manager/collection-types/${PAGE_UID}`;

interface PageLink {
  label: string | null;
  page: { id: Data.ID; documentId: Data.DocumentID; locale: string } | null;
}

interface Page {
  id: Data.ID;
  documentId: Data.DocumentID;
  title: string;
  sharedText: string | null;
  updatedAt: string;
  shared: PageLink;
}

let ctx: TestApp;
let rq: Client;

// Separates the updatedAt values the Content Manager status compares
const waitForNextSecond = () => setTimeout(1100);

const updateLocale = async (
  documentId: Data.DocumentID,
  locale: string,
  body: Record<string, unknown>
) => {
  const res = await rq.put(`${CM_URL}/${documentId}`, { query: { locale }, body });

  expect(res.status).toBe(200);
};

describe('i18n - Self-relation in a non-localized component with Draft & Publish', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'i18n-non-localized-self-relations',
      scaffold(app) {
        scaffoldComponent(app, {
          uid: 'default.page-link',
          displayName: 'page-link',
          attributes: {
            label: { type: 'string' },
            page: { type: 'relation', relation: 'oneToOne', target: PAGE_UID },
          },
        });
        scaffoldContentType(app, {
          displayName: 'page',
          singularName: 'page',
          pluralName: 'pages',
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
        });
      },
      seed: {
        adminUsers: [SUPER_ADMIN],
        locales: [{ name: 'French', code: 'fr' }],
      },
    });
    rq = await createAdminClient(ctx.server, SUPER_ADMIN);
  });

  afterAll(stopAllServers);

  const publish = (documentId: Data.DocumentID, locale: string) =>
    documents(ctx.server, PAGE_UID, 'publish', { documentId, locale });

  const createPage = async (title: string): Promise<Data.DocumentID> => {
    const created = await rq.post(CM_URL, { query: { locale: 'en' }, body: { title } });
    expect(created.status).toBe(201);

    return created.body.data.documentId;
  };

  // en and fr exist, the shared component links en to itself, and `locale` is published
  const createLinkedDocument = async (locale = '*'): Promise<Data.DocumentID> => {
    const documentId = await createPage('en');

    await updateLocale(documentId, 'fr', { title: 'fr' });
    await updateLocale(documentId, 'en', {
      title: 'en',
      shared: { label: 'Self', page: { connect: [{ documentId, locale: 'en' }] } },
    });
    await publish(documentId, locale);

    return documentId;
  };

  const getShared = async (
    documentId: Data.DocumentID,
    locale: string,
    status: 'draft' | 'published'
  ) =>
    documents<Page>(ctx.server, PAGE_UID, 'findOne', {
      documentId,
      locale,
      status,
      populate: { shared: { populate: ['page'] } },
    });

  const getStatus = async (documentId: Data.DocumentID, locale: string) => {
    const res = await rq.get(`${CM_URL}/${documentId}`, { query: { locale } });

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

    const published = await rq.post(`${CM_URL}/${documentId}/actions/publish`, {
      query: { locale: 'en' },
      body: {},
    });
    expect(published.status).toBe(200);

    const fr = await rq.get(`${CM_URL}/${documentId}`, { query: { locale: 'fr' } });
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

    const discarded = await rq.post(`${CM_URL}/${documentId}/actions/discard`, {
      query: { locale: 'en' },
      body: {},
    });
    expect(discarded.status).toBe(200);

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

    const published = await rq.post(`${CM_URL}/${documentId}/actions/publish`, {
      query: { locale: 'fr' },
      body: {},
    });
    expect(published.status).toBe(200);

    for (const locale of ['en', 'fr']) {
      const localePublished = await getShared(documentId, locale, 'published');
      expect(localePublished.shared.label).toBe('Self');
      expect(localePublished.shared.page).toBeNull();
    }
  });

  test('Publishing through update syncs a pending shared change to the other published locales', async () => {
    const target = await createPage('target');
    await updateLocale(target, 'fr', { title: 'target fr' });
    await publish(target, '*');

    const documentId = await createPage('en');
    await updateLocale(documentId, 'fr', { title: 'fr' });

    const shared = { label: 'a', page: { connect: [{ documentId: target, locale: 'en' }] } };
    await updateLocale(documentId, 'en', { title: 'en', sharedText: 'a', shared });
    await publish(documentId, '*');

    // Shared change saved in the en draft only
    await updateLocale(documentId, 'en', {
      title: 'en',
      sharedText: 'b',
      shared: { ...shared, label: 'b' },
    });

    // Publish en through update without changing the shared fields, as REST PUT does
    await documents(ctx.server, PAGE_UID, 'update', {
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
