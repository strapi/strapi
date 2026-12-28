/**
 * visible: false relations must survive documents().update(..., status: 'published').
 * Internal publish load must populate invisible relations so the new published row re-attaches links.
 */
// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import { afterAll, beforeAll, describe, expect } from 'vitest';
import {
  documents,
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { UID } from '@strapi/types';

import { setupApp, type TestApp } from '../../../../helpers';
import { createTestInTransaction, scaffoldDatabaseReset } from '../../utils/db-reset';
import type { Fixture } from '../../utils/fixtures';

let ctx: TestApp;
const testInTransaction = createTestInTransaction(() => ctx.server);

const ARTICLE_UID: UID.ContentType = 'api::article.article';
const LEGACY_UID: UID.ContentType = 'api::legacy.legacy';

const articleModel: ContentTypeDefinition = {
  attributes: {
    title: {
      type: 'string',
    },
    // The other side of the `article` relation of `api::legacy.legacy`, hidden
    legacy: {
      type: 'relation',
      relation: 'oneToOne',
      target: LEGACY_UID,
      mappedBy: 'article',
      visible: false,
    },
  },
  draftAndPublish: true,
  displayName: 'Article',
  singularName: 'article',
  pluralName: 'articles',
};

const legacyModel: ContentTypeDefinition = {
  attributes: {
    code: {
      type: 'string',
    },
    article: {
      type: 'relation',
      relation: 'oneToOne',
      target: ARTICLE_UID,
      inversedBy: 'legacy',
    },
  },
  draftAndPublish: false,
  displayName: 'Legacy',
  singularName: 'legacy',
  pluralName: 'legacies',
};

describe('Document Service invisible inverse oneToOne', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'document-service-relations-invisible-relation-republish',
      scaffold(app) {
        scaffoldDatabaseReset(app);
        scaffoldContentType(app, articleModel);
        scaffoldContentType(app, legacyModel);
      },
    });
  });

  afterAll(stopAllServers);

  testInTransaction(
    'published update keeps invisible mappedBy oneToOne when payload omits that relation',
    async () => {
      const article = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
        data: { title: 'republish-title' },
        status: 'published',
      });

      const legacy = await documents<Fixture>(ctx.server, LEGACY_UID, 'create', {
        data: {
          code: 'republish-code',
          article: article.documentId,
        },
      });

      let published = await documents<Fixture | null>(ctx.server, ARTICLE_UID, 'findFirst', {
        filters: { documentId: article.documentId },
        status: 'published',
        populate: { legacy: true },
      });

      expect(published?.legacy?.documentId).toBe(legacy.documentId);

      await documents(ctx.server, ARTICLE_UID, 'update', {
        documentId: article.documentId,
        data: { title: 'republish-title-updated' },
        status: 'published',
      });

      published = await documents<Fixture | null>(ctx.server, ARTICLE_UID, 'findFirst', {
        filters: { documentId: article.documentId },
        status: 'published',
        populate: { legacy: true },
      });

      expect(published?.title).toBe('republish-title-updated');
      expect(published?.legacy?.documentId).toBe(legacy.documentId);
    }
  );
});
