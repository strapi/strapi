/**
 * Relation id resolution for non-localized content types when database rows still
 * carry a stale locale column value (e.g. after i18n was disabled on the type).
 */
// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import { afterAll, beforeAll, describe, expect } from 'vitest';
import {
  documents,
  queryDb,
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { setupApp, type TestApp } from '../../../../helpers';
import { createTestInTransaction, scaffoldDatabaseReset } from '../../utils/db-reset';
import type { Fixture } from '../../utils/fixtures';

let ctx: TestApp;
const testInTransaction = createTestInTransaction(() => ctx.server);

const FEATURE_UID: UID.ContentType = 'api::feature.feature';
const FEATURE_CATEGORY_UID: UID.ContentType = 'api::feature-category.feature-category';

const featureModel: ContentTypeDefinition = {
  attributes: {
    title: {
      type: 'string',
    },
    feature_category: {
      type: 'relation',
      relation: 'manyToOne',
      target: FEATURE_CATEGORY_UID,
      inversedBy: 'features',
    },
  },
  draftAndPublish: true,
  displayName: 'Feature',
  singularName: 'feature',
  pluralName: 'features',
};

const featureCategoryModel: ContentTypeDefinition = {
  attributes: {
    title: {
      type: 'string',
    },
    features: {
      type: 'relation',
      relation: 'oneToMany',
      target: FEATURE_UID,
      mappedBy: 'feature_category',
    },
  },
  draftAndPublish: true,
  displayName: 'Feature category',
  singularName: 'feature-category',
  pluralName: 'feature-categories',
};

describe('Document Service - non-localized relation locale resolution', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'document-service-relations-non-localized-stale-locale',
      scaffold(app) {
        scaffoldDatabaseReset(app);
        scaffoldContentType(app, featureModel);
        scaffoldContentType(app, featureCategoryModel);
      },
    });
  });

  afterAll(stopAllServers);

  testInTransaction(
    'publishes mappedBy oneToMany when related rows have a stale locale column',
    async () => {
      const feature = await documents<Fixture>(ctx.server, FEATURE_UID, 'create', {
        data: { title: 'Stale locale feature' },
      });

      await queryDb(ctx.server, FEATURE_UID, 'updateMany', {
        where: { documentId: feature.documentId },
        data: { locale: 'en' },
      });

      const category = await documents<Fixture>(ctx.server, FEATURE_CATEGORY_UID, 'create', {
        data: { title: 'Category' },
      });

      await documents(ctx.server, FEATURE_CATEGORY_UID, 'update', {
        documentId: category.documentId,
        data: {
          features: { connect: [{ documentId: feature.documentId }] },
        },
      });

      const draftFeature = await documents<Fixture | null>(ctx.server, FEATURE_UID, 'findFirst', {
        documentId: feature.documentId,
        status: 'draft',
        populate: { feature_category: true },
      });

      expect(draftFeature?.feature_category?.documentId).toBe(category.documentId);

      const { entries } = await documents<{ documentId: Data.DocumentID; entries: Fixture[] }>(
        ctx.server,
        FEATURE_CATEGORY_UID,
        'publish',
        { documentId: category.documentId }
      );

      expect(entries).toHaveLength(1);
      expect(entries[0].publishedAt).toBeTruthy();
    }
  );
});
