// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { documents, queryDb, stopAllServers } from '@strapi/tests-shared';
import type { UID } from '@strapi/types';

import { setupDatabaseReset } from '../utils/db-reset';
import type { Fixture } from '../utils/fixtures';
import baseResources from './resources';
import * as schemas from './resources/schemas';
import {
  ARTICLE_UID,
  createDbHelpers,
  setupDocumentServiceApp,
  type DocumentServiceApp,
  type Resources,
} from './utils';

const MIXED_CONTENT_UID: UID.ContentType = 'api::mixed-content.mixed-content';
const FILE_UID: UID.ContentType = 'plugin::upload.file';

const resources: Resources = {
  ...baseResources,
  components: [
    ...baseResources.components,
    schemas.mixedContentNestedMediaLeaf,
    schemas.mixedContentNestedMediaWrapper,
  ],
  contentTypes: baseResources.contentTypes.map((contentType) =>
    contentType === schemas.mixedContent
      ? {
          ...contentType,
          attributes: {
            ...contentType.attributes,
            nestedSharedComponent: {
              type: 'component',
              component: 'mixed-content.mixed-content-nested-media-wrapper',
              repeatable: false,
              pluginOptions: {
                i18n: {
                  localized: false,
                },
              },
            },
            images: {
              type: 'component',
              component: 'mixed-content.mixed-content-nested-media-leaf',
              repeatable: true,
            },
          },
        }
      : contentType
  ),
};

let ctx: DocumentServiceApp;
const { findArticleDb } = createDbHelpers(() => ctx.server);

const omit = (object: Fixture, key: string) =>
  Object.fromEntries(Object.entries(object).filter(([name]) => name !== key));

const updateArticle = async (params: Record<string, unknown>) => {
  return documents<Fixture | null>(ctx.server, ARTICLE_UID, 'update', { ...params });
};

beforeAll(async () => {
  ctx = await setupDocumentServiceApp({ name: 'document-service-update', resources });
});

afterAll(stopAllServers);

describe('Document Service', () => {
  setupDatabaseReset(() => ctx.server);

  describe('Update', () => {
    test('Can update a draft', async () => {
      const articleDb = await findArticleDb({ title: 'Article1-Draft-EN' });

      const data = {
        title: 'Updated Document',
        comp: {
          text: 'comp-1',
        },
        dz: [
          {
            __component: 'article.dz-comp',
            name: 'dz-comp-1',
          },
        ],
      };

      const article = await updateArticle({
        documentId: articleDb!.documentId,
        data,
        populate: '*',
      });

      // verify that the returned document was updated
      expect(article).toMatchObject({
        ...omit(articleDb!, 'updatedAt'),
        ...data,
      });
    });

    test('Can update a draft article in dutch', async () => {
      const articleDb = await findArticleDb({ title: 'Article1-Draft-NL' });

      const data = { title: 'updated document' };

      // Update an existing locale of a document
      const article = await updateArticle({
        documentId: articleDb!.documentId,
        locale: 'nl',
        data,
      });

      // verify that the returned document was updated
      expect(article).toMatchObject({
        ...omit(articleDb!, 'updatedAt'),
        ...data,
      });

      // verity others locales are not updated
      const enLocale = await findArticleDb({ title: 'Article1-Draft-EN' });
      expect(enLocale).not.toBeNull();
    });

    test('Create a new locale for an existing document', async () => {
      const articleDb = await findArticleDb({ title: 'Article1-Draft-EN' });
      const newName = 'updated document';

      // Create a new article in spanish
      const data = { title: newName };
      const article = await updateArticle({
        documentId: articleDb!.documentId,
        locale: 'es',
        data,
      });

      // verify that the returned document was updated
      expect(article).toMatchObject({
        documentId: articleDb!.documentId,
        locale: 'es',
        ...data,
      });

      // verify it was updated in the database
      const updatedArticleDb = await findArticleDb({ title: newName });
      expect(updatedArticleDb).toMatchObject(article!);

      // verity others locales are not updated
      const enLocale = await findArticleDb({ title: 'Article1-Draft-EN' });
      expect(enLocale).not.toBeNull();
    });

    test('Can update a draft and publish it', async () => {
      const articleDb = await findArticleDb({ title: 'Article1-Draft-EN' });

      const article = await updateArticle({
        documentId: articleDb!.documentId,
        data: { title: 'Updated Document' },
        status: 'published',
      });

      expect(article).toMatchObject({
        title: 'Updated Document',
        publishedAt: expect.any(String),
      });
    });

    test('Returns null if document to update does not exist', async () => {
      const article = await updateArticle({
        documentId: 'does-not-exist',
        data: { title: 'updated document' },
      });

      expect(article).toBeNull();
    });

    test('Preserves non-localized fields when updating localized content for new locale', async () => {
      // Covers issue https://github.com/strapi/strapi/issues/21594

      // Create a document with both localized and non-localized fields
      const originalDoc = await documents<Fixture>(ctx.server, MIXED_CONTENT_UID, 'create', {
        data: {
          localizedText: 'Original Text',
          sharedText: 'Shared Content',
        },
        locale: 'en',
      });

      const updatedDoc = await documents<Fixture>(ctx.server, MIXED_CONTENT_UID, 'update', {
        documentId: originalDoc.documentId,
        locale: 'es',
        data: {
          localizedText: 'Texto Español',
        },
      });

      expect(updatedDoc).toMatchObject({
        documentId: originalDoc.documentId,
        locale: 'es',
        localizedText: 'Texto Español',
        // Non-localized field should remain unchanged
        sharedText: 'Shared Content',
      });

      const originalEnDoc = await documents<Fixture>(ctx.server, MIXED_CONTENT_UID, 'findOne', {
        documentId: originalDoc.documentId,
        locale: 'en',
      });

      expect(originalEnDoc).toMatchObject({
        documentId: originalDoc.documentId,
        locale: 'en',
        localizedText: 'Original Text',
        sharedText: 'Shared Content',
      });
    });

    test('Links media by documentId inside a repeatable component', async () => {
      const uploadedFile = await queryDb<Fixture>(ctx.server, FILE_UID, 'create', {
        data: {
          name: 'thumbnail.jpg',
          alternativeText: 'thumbnail',
          caption: 'thumbnail',
          folderPath: '/',
          hash: 'thumbnail_hash',
          ext: '.jpg',
          mime: 'image/jpeg',
          size: 1,
          provider: 'local',
          url: '/uploads/thumbnail.jpg',
          publishedAt: new Date(),
        },
      });
      const originalDoc = await documents<Fixture>(ctx.server, MIXED_CONTENT_UID, 'create', {
        data: {
          localizedText: 'Original Text',
        },
      });

      const updatedDoc = await documents<Fixture>(ctx.server, MIXED_CONTENT_UID, 'update', {
        documentId: originalDoc.documentId,
        data: {
          images: [{ media: uploadedFile.documentId }],
        },
        populate: ['images.media'],
      });

      expect(updatedDoc.images).toEqual([
        expect.objectContaining({
          media: expect.objectContaining({
            id: uploadedFile.id,
            documentId: uploadedFile.documentId,
          }),
        }),
      ]);
    });

    test('Preserves non-localized media fields when creating a new locale', async () => {
      // Covers issue https://github.com/strapi/strapi/issues/25178
      const uploadedFile = await queryDb<Fixture>(ctx.server, FILE_UID, 'create', {
        data: {
          name: 'shared-image.jpg',
          alternativeText: 'shared image',
          caption: 'shared image',
          folderPath: '/',
          hash: 'shared_image_hash',
          ext: '.jpg',
          mime: 'image/jpeg',
          size: 1,
          provider: 'local',
          url: '/uploads/shared-image.jpg',
          publishedAt: new Date(),
        },
      });

      const originalDoc = await documents<Fixture>(ctx.server, MIXED_CONTENT_UID, 'create', {
        data: {
          localizedText: 'Original Text',
          sharedText: 'Shared Content',
          sharedMedia: uploadedFile.id,
          nestedSharedComponent: {
            nestedLeaf: {
              media: uploadedFile.id,
            },
          },
        },
        locale: 'en',
        populate: ['sharedMedia', 'nestedSharedComponent.nestedLeaf.media'],
      });

      expect(originalDoc.sharedMedia).toMatchObject({ id: uploadedFile.id });
      expect(originalDoc.nestedSharedComponent).toMatchObject({
        nestedLeaf: {
          media: {
            id: uploadedFile.id,
          },
        },
      });

      // Verify the raw DB entry persisted sharedMedia as a relation before testing locale creation.
      const originalDocFromDb = await queryDb<Fixture | null>(
        ctx.server,
        MIXED_CONTENT_UID,
        'findOne',
        {
          where: { documentId: originalDoc.documentId, locale: 'en', publishedAt: null },
          populate: ['sharedMedia', 'nestedSharedComponent.nestedLeaf.media'],
        }
      );

      expect(originalDocFromDb).toMatchObject({
        documentId: originalDoc.documentId,
        locale: 'en',
        sharedMedia: {
          id: uploadedFile.id,
          documentId: uploadedFile.documentId,
        },
        nestedSharedComponent: {
          nestedLeaf: {
            media: {
              id: uploadedFile.id,
              documentId: uploadedFile.documentId,
            },
          },
        },
      });

      const localizedDoc = await documents<Fixture>(ctx.server, MIXED_CONTENT_UID, 'update', {
        documentId: originalDoc.documentId,
        locale: 'es',
        data: {
          localizedText: 'Texto Espanol',
        },
        populate: ['sharedMedia', 'nestedSharedComponent.nestedLeaf.media'],
      });

      const [originalEnDoc, localizedEsDoc] = await Promise.all([
        documents<Fixture>(ctx.server, MIXED_CONTENT_UID, 'findOne', {
          documentId: originalDoc.documentId,
          locale: 'en',
          populate: ['sharedMedia', 'nestedSharedComponent.nestedLeaf.media'],
        }),
        documents<Fixture>(ctx.server, MIXED_CONTENT_UID, 'findOne', {
          documentId: originalDoc.documentId,
          locale: 'es',
          populate: ['sharedMedia', 'nestedSharedComponent.nestedLeaf.media'],
        }),
      ]);

      expect(originalEnDoc).toMatchObject({
        documentId: originalDoc.documentId,
        locale: 'en',
        sharedMedia: {
          id: uploadedFile.id,
          documentId: uploadedFile.documentId,
        },
        nestedSharedComponent: {
          nestedLeaf: {
            media: {
              id: uploadedFile.id,
              documentId: uploadedFile.documentId,
            },
          },
        },
      });
      expect(localizedEsDoc).toMatchObject({
        documentId: originalDoc.documentId,
        locale: 'es',
        sharedMedia: {
          id: uploadedFile.id,
          documentId: uploadedFile.documentId,
        },
        nestedSharedComponent: {
          nestedLeaf: {
            media: {
              id: uploadedFile.id,
              documentId: uploadedFile.documentId,
            },
          },
        },
      });
      expect(localizedDoc).toMatchObject({
        documentId: originalDoc.documentId,
        locale: 'es',
        localizedText: 'Texto Espanol',
        sharedText: 'Shared Content',
        sharedMedia: {
          id: uploadedFile.id,
          documentId: uploadedFile.documentId,
        },
        nestedSharedComponent: {
          nestedLeaf: {
            media: {
              id: uploadedFile.id,
              documentId: uploadedFile.documentId,
            },
          },
        },
      });
    });

    test('Syncs non-localized media fields when updating an existing locale', async () => {
      const initialFile = await queryDb<Fixture>(ctx.server, FILE_UID, 'create', {
        data: {
          name: 'initial-image.jpg',
          alternativeText: 'initial image',
          caption: 'initial image',
          folderPath: '/',
          hash: 'initial_image_hash',
          ext: '.jpg',
          mime: 'image/jpeg',
          size: 1,
          provider: 'local',
          url: '/uploads/initial-image.jpg',
          publishedAt: new Date(),
        },
      });
      const replacementFile = await queryDb<Fixture>(ctx.server, FILE_UID, 'create', {
        data: {
          name: 'replacement-image.jpg',
          alternativeText: 'replacement image',
          caption: 'replacement image',
          folderPath: '/',
          hash: 'replacement_image_hash',
          ext: '.jpg',
          mime: 'image/jpeg',
          size: 1,
          provider: 'local',
          url: '/uploads/replacement-image.jpg',
          publishedAt: new Date(),
        },
      });

      const originalDoc = await documents<Fixture>(ctx.server, MIXED_CONTENT_UID, 'create', {
        data: {
          localizedText: 'Original Text',
          sharedText: 'Shared Content',
          sharedMedia: initialFile.id,
        },
        locale: 'en',
      });

      await documents(ctx.server, MIXED_CONTENT_UID, 'update', {
        documentId: originalDoc.documentId,
        locale: 'es',
        data: {
          localizedText: 'Texto Espanol',
        },
      });

      const updatedEnDoc = await documents<Fixture>(ctx.server, MIXED_CONTENT_UID, 'update', {
        documentId: originalDoc.documentId,
        locale: 'en',
        data: {
          sharedMedia: replacementFile.id,
        },
        populate: ['sharedMedia'],
      });

      const [finalEnDoc, finalEsDoc] = await Promise.all([
        documents<Fixture>(ctx.server, MIXED_CONTENT_UID, 'findOne', {
          documentId: originalDoc.documentId,
          locale: 'en',
          populate: ['sharedMedia'],
        }),
        documents<Fixture>(ctx.server, MIXED_CONTENT_UID, 'findOne', {
          documentId: originalDoc.documentId,
          locale: 'es',
          populate: ['sharedMedia'],
        }),
      ]);

      expect(updatedEnDoc).toMatchObject({
        documentId: originalDoc.documentId,
        locale: 'en',
        sharedMedia: {
          id: replacementFile.id,
          documentId: replacementFile.documentId,
        },
      });
      expect(finalEnDoc).toMatchObject({
        documentId: originalDoc.documentId,
        locale: 'en',
        localizedText: 'Original Text',
        sharedMedia: {
          id: replacementFile.id,
          documentId: replacementFile.documentId,
        },
      });
      expect(finalEsDoc).toMatchObject({
        documentId: originalDoc.documentId,
        locale: 'es',
        localizedText: 'Texto Espanol',
        sharedMedia: {
          id: replacementFile.id,
          documentId: replacementFile.documentId,
        },
      });
    });
  });
});
