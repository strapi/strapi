// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { documents, stopAllServers } from '@strapi/tests-shared';
import type { Data } from '@strapi/types';

import type { Fixture } from '../utils/fixtures';
import {
  ARTICLE_UID,
  setupDocumentServiceApp,
  type DocumentServiceApp,
  type Resources,
} from './utils';

type PublishResult = { documentId: Data.DocumentID; entries: Fixture[] };

// Minimal schema — only what this test needs (title + i18n + draftAndPublish).
const resources: Resources = {
  contentTypes: [
    {
      kind: 'collectionType',
      collectionName: 'articles',
      singularName: 'article',
      pluralName: 'articles',
      displayName: 'Article',
      draftAndPublish: true,
      pluginOptions: { i18n: { localized: true } },
      attributes: {
        title: {
          type: 'string',
          pluginOptions: { i18n: { localized: true } },
        },
      },
    },
  ],
  components: [],
  fixtures: [{ model: 'article', uid: ARTICLE_UID, entries: [] }],
  locales: [{ name: 'French', code: 'fr' }],
};

let ctx: DocumentServiceApp;

beforeAll(async () => {
  ctx = await setupDocumentServiceApp({
    name: 'document-service-document-id-uniqueness',
    resources,
  });
});

afterAll(stopAllServers);

describe('Document Service - Document ID Uniqueness', () => {
  it('prevents creating a document with a duplicate documentId', async () => {
    const documentId: Data.DocumentID = 'test-duplicate-id';

    await documents(ctx.server, ARTICLE_UID, 'create', { data: { documentId, title: 'test-1' } });

    await expect(
      documents(ctx.server, ARTICLE_UID, 'create', { data: { documentId, title: 'test-2' } })
    ).rejects.toMatchObject({
      name: 'ApplicationError',
      message: expect.stringContaining(
        `A draft entry with documentId "${documentId}" and locale "en" already exists for UID "${ARTICLE_UID}". This combination must be unique.`
      ),
    });
  });

  it('prevents creating a document with a duplicate documentId and same locale', async () => {
    const documentId: Data.DocumentID = 'test-fully-duplicate';
    const locale = 'en';

    await documents(ctx.server, ARTICLE_UID, 'create', {
      data: { documentId, title: 'test-1' },
      locale,
    });

    await expect(
      documents(ctx.server, ARTICLE_UID, 'create', {
        data: { documentId, title: 'test-2' },
        locale,
      })
    ).rejects.toMatchObject({
      name: 'ApplicationError',
      message: expect.stringContaining(
        `A draft entry with documentId "${documentId}" and locale "${locale}" already exists for UID "${ARTICLE_UID}". This combination must be unique.`
      ),
    });
  });

  it('allows creating documents with the same documentId but different locales ', async () => {
    const documentId: Data.DocumentID = 'test-diff-locale';

    const docEN = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
      data: { documentId, title: 'English version' },
      locale: 'en',
    });
    expect(docEN.locale).toBe('en');

    const docFR = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
      data: { documentId, title: 'French version' },
      locale: 'fr',
    });
    expect(docFR.locale).toBe('fr');
  });

  it('allows creating a published document with the same documentId and locale as a draft', async () => {
    const documentId: Data.DocumentID = 'test-published-draft-same-document-id';

    await documents(ctx.server, ARTICLE_UID, 'create', {
      data: { documentId, title: 'English version' },
      locale: 'en',
    });

    const publishedResult = await documents<PublishResult>(ctx.server, ARTICLE_UID, 'publish', {
      documentId,
    });

    expect(publishedResult.entries).toHaveLength(1);
    expect(publishedResult.entries[0].title).toBe('English version');
    expect(publishedResult.entries[0].locale).toBe('en');
  });
});
