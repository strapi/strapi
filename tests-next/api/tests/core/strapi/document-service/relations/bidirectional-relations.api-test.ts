/**
 * Bidirectional relations need special handling when republishing entries.
 *
 * When republishing an entry (e.g., Tag) that another entry or component has a
 * bidirectional relation to:
 * 1. The old published entry is deleted → FK CASCADE removes join table entries
 * 2. A new published entry is created with a new entity ID
 * 3. bidirectionalRelations.sync() must re-insert the cascade-deleted join entries
 *    pointing to the new entity ID, not just update their order.
 *
 * Without the fix, sync() only does an UPDATE (for order), which affects 0 rows
 * because the entry was deleted. The relation is permanently lost.
 */
// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import { afterAll, beforeAll, describe, expect } from 'vitest';
import {
  documents,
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

const ARTICLE_UID: UID.ContentType = 'api::article.article';
const AUTHOR_UID: UID.ContentType = 'api::author.author';
const PRODUCT_UID: UID.ContentType = 'api::product.product';
const TAG_UID: UID.ContentType = 'api::tag.tag';

/** What `publish` returns. */
interface PublishResult {
  documentId: Data.DocumentID;
  entries: Fixture[];
}

const articleModel: ContentTypeDefinition = {
  attributes: {
    title: {
      type: 'string',
    },
    authors: {
      type: 'relation',
      relation: 'manyToMany',
      target: AUTHOR_UID,
      mappedBy: 'articles',
    },
  },
  draftAndPublish: true,
  displayName: 'Article',
  singularName: 'article',
  pluralName: 'articles',
};

const authorModel: ContentTypeDefinition = {
  attributes: {
    name: {
      type: 'string',
    },
    articles: {
      type: 'relation',
      relation: 'manyToMany',
      target: ARTICLE_UID,
      inversedBy: 'authors',
    },
  },
  draftAndPublish: true,
  displayName: 'Author',
  singularName: 'author',
  pluralName: 'authors',
};

// Tag model — `products` is the inverse side of Product's `tags`
const tagModel: ContentTypeDefinition = {
  attributes: {
    name: {
      type: 'string',
    },
    products: {
      type: 'relation',
      relation: 'manyToMany',
      target: PRODUCT_UID,
      mappedBy: 'tags',
    },
  },
  draftAndPublish: true,
  displayName: 'Tag',
  singularName: 'tag',
  pluralName: 'tags',
};

// Product has a bidirectional manyToMany with Tag.
const productModel: ContentTypeDefinition = {
  attributes: {
    name: {
      type: 'string',
    },
    tags: {
      type: 'relation',
      relation: 'manyToMany',
      target: TAG_UID,
      inversedBy: 'products',
    },
  },
  draftAndPublish: true,
  displayName: 'Product',
  singularName: 'product',
  pluralName: 'products',
};

describe('Document Service bidirectional relations', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'document-service-relations-bidirectional-relations',
      scaffold(app) {
        scaffoldDatabaseReset(app);
        [articleModel, authorModel, tagModel, productModel].forEach((model) =>
          scaffoldContentType(app, model)
        );
      },
    });
  });

  afterAll(stopAllServers);

  testInTransaction(
    'Relation order is preserved after unpublish and republish of a related entry',
    async () => {
      // Create authors out of alphabetical order so correct ordering is not an accident of id sort
      const authorC = await documents<Fixture>(ctx.server, AUTHOR_UID, 'create', {
        data: { name: 'Author C' },
      });
      const authorA = await documents<Fixture>(ctx.server, AUTHOR_UID, 'create', {
        data: { name: 'Author A' },
      });
      const authorB = await documents<Fixture>(ctx.server, AUTHOR_UID, 'create', {
        data: { name: 'Author B' },
      });

      // Step 2: Create Article with relations to all three authors in order (not creation order)
      const article = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
        data: {
          title: 'Test Article',
          authors: [
            { documentId: authorA.documentId },
            { documentId: authorB.documentId },
            { documentId: authorC.documentId },
          ],
        },
      });

      // Step 3: Publish everything (authors in non-alphabetical publish order, then article)
      await documents(ctx.server, AUTHOR_UID, 'publish', { documentId: authorC.documentId });
      await documents(ctx.server, AUTHOR_UID, 'publish', { documentId: authorA.documentId });
      await documents(ctx.server, AUTHOR_UID, 'publish', { documentId: authorB.documentId });
      await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: article.documentId });

      // Step 4: Verify Article published shows A, B, C in order
      let publishedArticle = await documents<Fixture | null>(ctx.server, ARTICLE_UID, 'findFirst', {
        filters: { title: 'Test Article' },
        populate: { authors: true },
        status: 'published',
      });

      expect(publishedArticle?.authors).toHaveLength(3);
      expect(publishedArticle?.authors?.map((a: Fixture) => a.name)).toEqual([
        'Author A',
        'Author B',
        'Author C',
      ]);

      // Step 5: Unpublish Author B
      await documents(ctx.server, AUTHOR_UID, 'unpublish', { documentId: authorB.documentId });

      // Step 6: Republish Author B
      await documents(ctx.server, AUTHOR_UID, 'publish', { documentId: authorB.documentId });

      // Step 7: Verify Article published relations still show A, B, C in correct order
      publishedArticle = await documents<Fixture | null>(ctx.server, ARTICLE_UID, 'findFirst', {
        filters: { title: 'Test Article' },
        populate: { authors: true },
        status: 'published',
      });

      expect(publishedArticle?.authors).toHaveLength(3);
      expect(publishedArticle?.authors?.map((a: Fixture) => a.name)).toEqual([
        'Author A',
        'Author B',
        'Author C',
      ]);
    }
  );

  /**
   * Publishing articles and authors in an interleaved order must preserve join-table order for
   * `author.articles` when draft data is already correct (related authors may still be draft
   * when some articles publish first).
   */
  testInTransaction(
    'interleaved article/author publishes: author-side article order should match draft',
    async () => {
      const articleTitlesOnAuthor = (authorEntry: Fixture | null) =>
        (authorEntry?.articles as Fixture[] | undefined)?.map((a) => a.title) ?? [];

      const periphZ = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
        data: { title: 'ix-periph-Z' },
      });
      const periphM = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
        data: { title: 'ix-periph-M' },
      });
      const periphA = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
        data: { title: 'ix-periph-A' },
      });

      const authZ = await documents<Fixture>(ctx.server, AUTHOR_UID, 'create', {
        data: { name: 'ix-auth-Z' },
      });
      const authM = await documents<Fixture>(ctx.server, AUTHOR_UID, 'create', {
        data: { name: 'ix-auth-M' },
      });
      const authA = await documents<Fixture>(ctx.server, AUTHOR_UID, 'create', {
        data: { name: 'ix-auth-A' },
      });

      const hub = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
        data: { title: 'ix-hub-main' },
      });

      await documents(ctx.server, ARTICLE_UID, 'update', {
        documentId: hub.documentId,
        data: {
          authors: {
            set: [
              { documentId: authM.documentId },
              { documentId: authZ.documentId },
              { documentId: authA.documentId },
            ],
          },
        },
      });

      await documents(ctx.server, AUTHOR_UID, 'update', {
        documentId: authZ.documentId,
        data: {
          articles: {
            set: [
              { documentId: periphA.documentId },
              { documentId: hub.documentId },
              { documentId: periphM.documentId },
            ],
          },
        },
      });
      await documents(ctx.server, AUTHOR_UID, 'update', {
        documentId: authM.documentId,
        data: {
          articles: {
            set: [
              { documentId: hub.documentId },
              { documentId: periphZ.documentId },
              { documentId: periphA.documentId },
            ],
          },
        },
      });
      await documents(ctx.server, AUTHOR_UID, 'update', {
        documentId: authA.documentId,
        data: {
          articles: {
            set: [
              { documentId: periphZ.documentId },
              { documentId: periphM.documentId },
              { documentId: hub.documentId },
            ],
          },
        },
      });

      const draftAuthZ = await documents<Fixture | null>(ctx.server, AUTHOR_UID, 'findFirst', {
        filters: { name: 'ix-auth-Z' },
        populate: { articles: true },
        status: 'draft',
      });
      const expectedAuthZ = ['ix-periph-A', 'ix-hub-main', 'ix-periph-M'];
      expect(articleTitlesOnAuthor(draftAuthZ)).toEqual(expectedAuthZ);

      // Intentionally interleave: some articles publish before all authors are published.
      await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: periphM.documentId });
      await documents(ctx.server, AUTHOR_UID, 'publish', { documentId: authA.documentId });
      await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: periphA.documentId });
      await documents(ctx.server, AUTHOR_UID, 'publish', { documentId: authZ.documentId });
      await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: periphZ.documentId });
      await documents(ctx.server, AUTHOR_UID, 'publish', { documentId: authM.documentId });
      await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: hub.documentId });

      const publishedAuthZ = await documents<Fixture | null>(ctx.server, AUTHOR_UID, 'findFirst', {
        filters: { name: 'ix-auth-Z' },
        populate: { articles: true },
        status: 'published',
      });

      expect(articleTitlesOnAuthor(publishedAuthZ)).toEqual(expectedAuthZ);
    }
  );

  testInTransaction('Sync bidirectional relations on republish of related entry', async () => {
    // Create and publish Tag
    const tag = await documents<Fixture>(ctx.server, TAG_UID, 'create', {
      data: { name: 'Tag1' },
    });
    await documents(ctx.server, TAG_UID, 'publish', { documentId: tag.documentId });

    // Create and publish Product with the tag
    const product = await documents<Fixture>(ctx.server, PRODUCT_UID, 'create', {
      data: {
        name: 'Product1',
        tags: [{ documentId: tag.documentId }],
      },
    });
    await documents(ctx.server, PRODUCT_UID, 'publish', { documentId: product.documentId });

    // Update the tag name and republish it.
    // This creates a new entity ID for the published tag,
    // and cascade-deletes old join entries pointing to old_tag_id.
    await documents(ctx.server, TAG_UID, 'update', {
      documentId: tag.documentId,
      data: { name: 'Tag1 Updated' },
    });
    const republishedTag = await documents<PublishResult>(ctx.server, TAG_UID, 'publish', {
      documentId: tag.documentId,
    });
    const newTagId = republishedTag.entries[0].id;

    // Fetch published product with populated tags
    const publishedProduct = await documents<Fixture | null>(ctx.server, PRODUCT_UID, 'findOne', {
      documentId: product.documentId,
      populate: { tags: true },
      status: 'published',
    });

    // The product should still have the tag, pointing to the new entity ID
    expect(publishedProduct?.tags).toHaveLength(1);
    expect(publishedProduct?.tags[0]).toMatchObject({
      id: newTagId,
      name: 'Tag1 Updated',
    });
  });

  testInTransaction(
    'Removed bidirectional relation not returned after republish of parent',
    async () => {
      // Create and publish two Tags
      const tag1 = await documents<Fixture>(ctx.server, TAG_UID, 'create', {
        data: { name: 'TagA' },
      });
      const tag2 = await documents<Fixture>(ctx.server, TAG_UID, 'create', {
        data: { name: 'TagB' },
      });
      await documents(ctx.server, TAG_UID, 'publish', { documentId: tag1.documentId });
      await documents(ctx.server, TAG_UID, 'publish', { documentId: tag2.documentId });

      // Create and publish Product with both tags
      const product = await documents<Fixture>(ctx.server, PRODUCT_UID, 'create', {
        data: {
          name: 'Product3',
          tags: [{ documentId: tag1.documentId }, { documentId: tag2.documentId }],
        },
      });
      await documents(ctx.server, PRODUCT_UID, 'publish', { documentId: product.documentId });

      // Update product draft to remove tag2, then republish
      await documents(ctx.server, PRODUCT_UID, 'update', {
        documentId: product.documentId,
        data: {
          name: 'Product3',
          tags: [{ documentId: tag1.documentId }],
        },
      });
      await documents(ctx.server, PRODUCT_UID, 'publish', { documentId: product.documentId });

      // Fetch published product with populated tags
      const publishedProduct = await documents<Fixture | null>(ctx.server, PRODUCT_UID, 'findOne', {
        documentId: product.documentId,
        populate: { tags: true },
        status: 'published',
      });

      // Only tag1 should remain
      expect(publishedProduct?.tags).toHaveLength(1);
      expect(publishedProduct?.tags[0].documentId).toBe(tag1.documentId);
    }
  );

  testInTransaction(
    'Bidirectional relation order is preserved after republish of related entry',
    async () => {
      // Create and publish 3 Tags
      const tagA = await documents<Fixture>(ctx.server, TAG_UID, 'create', {
        data: { name: 'OrderTagA' },
      });
      const tagB = await documents<Fixture>(ctx.server, TAG_UID, 'create', {
        data: { name: 'OrderTagB' },
      });
      const tagC = await documents<Fixture>(ctx.server, TAG_UID, 'create', {
        data: { name: 'OrderTagC' },
      });
      await documents(ctx.server, TAG_UID, 'publish', { documentId: tagA.documentId });
      await documents(ctx.server, TAG_UID, 'publish', { documentId: tagB.documentId });
      await documents(ctx.server, TAG_UID, 'publish', { documentId: tagC.documentId });

      // Create and publish Product with tags in a specific order
      const product = await documents<Fixture>(ctx.server, PRODUCT_UID, 'create', {
        data: {
          name: 'Product4',
          tags: [
            { documentId: tagA.documentId },
            { documentId: tagB.documentId },
            { documentId: tagC.documentId },
          ],
        },
      });
      await documents(ctx.server, PRODUCT_UID, 'publish', { documentId: product.documentId });

      // Republish tagB (creates new entity ID, cascade-deletes old join entries)
      await documents(ctx.server, TAG_UID, 'update', {
        documentId: tagB.documentId,
        data: { name: 'OrderTagB Updated' },
      });
      await documents(ctx.server, TAG_UID, 'publish', { documentId: tagB.documentId });

      // Fetch published product with populated tags
      const publishedProduct = await documents<Fixture | null>(ctx.server, PRODUCT_UID, 'findOne', {
        documentId: product.documentId,
        populate: { tags: true },
        status: 'published',
      });

      // All 3 tags should still be present in the original order after republishing tagB
      expect(publishedProduct?.tags.map((t: Fixture) => t.name)).toEqual([
        'OrderTagA',
        'OrderTagB Updated',
        'OrderTagC',
      ]);
    }
  );
});
